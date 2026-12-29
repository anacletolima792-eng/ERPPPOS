import {
  doc,
  getDoc,
  setDoc,
  deleteDoc,
} from 'firebase/firestore';
import {
  ref,
  getDownloadURL,
  deleteObject,
  getMetadata,
} from 'firebase/storage';
import { db, storage, auth } from './firebase';
import { Product } from '../types';
import { ProcessedProductImages } from '../utils/imageProcessor';

export const PRODUCT_IMAGES_COLLECTION = 'product_images';
const FSIMG_PREFIX = 'fsimg://';
const MAX_FS_IMAGE_DATA_URL_LEN = 250_000; // ~185 KB bruto (bem abaixo do limite de 1 MiB do Firestore)

const SESSION_CACHE_PREFIX = 'erp_img_url_v2_';
const IDB_NAME = 'erp_product_img_cache_v1';
const IDB_STORE = 'images';
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 dias (invalidado automaticamente quando imageUpdatedAt muda)
const SESSION_CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12h
const MAX_MEMORY_URL_CACHE = 2000;

interface CachedUrlEntry {
  url: string;
  ts: number;
}

interface ParsedFsImagePath {
  empresaId: string;
  produtoId: string;
  variant: 'thumb' | 'principal';
  docId: string;
}

const memoryUrlCache = new Map<string, CachedUrlEntry>();
const inFlightUrlRequests = new Map<string, Promise<string>>();
let idbPromise: Promise<IDBDatabase | null> | null = null;

// ==================== INDEXEDDB PERSISTENT CACHE ====================
function openImageCacheDb(): Promise<IDBDatabase | null> {
  if (typeof window === 'undefined' || typeof indexedDB === 'undefined') {
    return Promise.resolve(null);
  }
  if (idbPromise) return idbPromise;

  idbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(IDB_STORE)) {
          database.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return idbPromise;
}

async function getFromIdbCache(cacheKey: string): Promise<string | null> {
  try {
    const database = await openImageCacheDb();
    if (!database) return null;

    return await new Promise((resolve) => {
      try {
        const tx = database.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const req = store.get(cacheKey);
        req.onsuccess = () => {
          const entry = req.result as CachedUrlEntry | undefined;
          if (!entry?.url || typeof entry.ts !== 'number') {
            resolve(null);
            return;
          }
          if (Date.now() - entry.ts > CACHE_TTL_MS) {
            deleteFromIdbCache(cacheKey);
            resolve(null);
            return;
          }
          resolve(entry.url);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  } catch {
    return null;
  }
}

async function saveToIdbCache(cacheKey: string, url: string): Promise<void> {
  try {
    const database = await openImageCacheDb();
    if (!database) return;

    await new Promise<void>((resolve) => {
      try {
        const tx = database.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        const entry: CachedUrlEntry = { url, ts: Date.now() };
        store.put(entry, cacheKey);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // ignore cache write errors
  }
}

async function deleteFromIdbCache(cacheKey: string): Promise<void> {
  try {
    const database = await openImageCacheDb();
    if (!database) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = database.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(cacheKey);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // ignore
  }
}

async function invalidateIdbByPath(normalizedPath: string): Promise<void> {
  try {
    const database = await openImageCacheDb();
    if (!database) return;
    const prefix = `${normalizedPath}::`;
    await new Promise<void>((resolve) => {
      try {
        const tx = database.transaction(IDB_STORE, 'readwrite');
        const store = tx.objectStore(IDB_STORE);
        const req = store.openCursor();
        req.onsuccess = () => {
          const cursor = req.result;
          if (!cursor) return;
          if (typeof cursor.key === 'string' && cursor.key.startsWith(prefix)) {
            cursor.delete();
          }
          cursor.continue();
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // ignore
  }
}

export async function clearAllCachedProductImages(): Promise<void> {
  memoryUrlCache.clear();
  if (typeof window !== 'undefined') {
    try {
      for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
        const k = window.sessionStorage.key(i);
        if (k && k.startsWith(SESSION_CACHE_PREFIX)) {
          window.sessionStorage.removeItem(k);
        }
      }
    } catch {
      // ignore
    }
  }
  try {
    const database = await openImageCacheDb();
    if (!database) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = database.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      } catch {
        resolve();
      }
    });
  } catch {
    // ignore
  }
}

// ==================== PATH HELPERS ====================
export function isFirestoreImagePath(path: string): boolean {
  return path.trim().startsWith(FSIMG_PREFIX);
}

export function normalizeStoragePath(path: string): string {
  const trimmed = path.trim();
  if (trimmed.startsWith(FSIMG_PREFIX)) {
    const inner = trimmed.slice(FSIMG_PREFIX.length).replace(/^\/+/, '');
    return `${FSIMG_PREFIX}${inner}`;
  }
  return trimmed.replace(/^\/+/, '');
}

function parseFirestoreImagePath(storagePath: string): ParsedFsImagePath | null {
  const normalized = normalizeStoragePath(storagePath);
  if (!normalized.startsWith(FSIMG_PREFIX)) return null;
  const inner = normalized.slice(FSIMG_PREFIX.length);
  const match = inner.match(/^empresas\/([^/]+)\/produtos\/([^/]+)\/(thumb|principal)\.webp$/);
  if (!match) return null;
  const [, empresaId, produtoId, variant] = match;
  return {
    empresaId,
    produtoId,
    variant: variant as 'thumb' | 'principal',
    docId: `${produtoId}_${variant}`,
  };
}

export function buildProductImagePaths(empresaId: string, produtoId: string): {
  thumbnailStoragePath: string;
  imageStoragePath: string;
} {
  const safeEmpresa = empresaId.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  const safeProduto = produtoId.trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!safeEmpresa || !safeProduto) {
    throw new Error('Identificador de empresa ou produto inválido para armazenamento de imagem.');
  }
  return {
    thumbnailStoragePath: `${FSIMG_PREFIX}empresas/${safeEmpresa}/produtos/${safeProduto}/thumb.webp`,
    imageStoragePath: `${FSIMG_PREFIX}empresas/${safeEmpresa}/produtos/${safeProduto}/principal.webp`,
  };
}

export function isPathOwnedByCompany(storagePath: string, empresaId: string): boolean {
  if (!storagePath || !empresaId) return false;
  const normalized = normalizeStoragePath(storagePath);
  const comparable = normalized.startsWith(FSIMG_PREFIX)
    ? normalized.slice(FSIMG_PREFIX.length)
    : normalized;
  return comparable.startsWith(`empresas/${empresaId}/`);
}

export function hasProductImage(
  product?: Partial<Pick<Product, 'thumbnailStoragePath' | 'imageStoragePath' | 'imageUrl'>> | null
): boolean {
  if (!product) return false;
  return Boolean(
    (product.thumbnailStoragePath && product.thumbnailStoragePath.trim()) ||
      (product.imageStoragePath && product.imageStoragePath.trim()) ||
      (product.imageUrl && product.imageUrl.trim())
  );
}

function getFirestoreImageDocRef(parsed: ParsedFsImagePath) {
  return doc(db, 'companies', parsed.empresaId, PRODUCT_IMAGES_COLLECTION, parsed.docId);
}

function makeCacheKey(storagePath: string, imageUpdatedAt?: string): string {
  return `${normalizeStoragePath(storagePath)}::${imageUpdatedAt || 'v0'}`;
}

function getFromSessionStorage(cacheKey: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(`${SESSION_CACHE_PREFIX}${cacheKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CachedUrlEntry;
    if (!parsed?.url || typeof parsed.ts !== 'number') return null;
    if (Date.now() - parsed.ts > SESSION_CACHE_TTL_MS) {
      window.sessionStorage.removeItem(`${SESSION_CACHE_PREFIX}${cacheKey}`);
      return null;
    }
    return parsed.url;
  } catch {
    return null;
  }
}

function saveToSessionStorage(cacheKey: string, url: string): void {
  if (typeof window === 'undefined') return;
  try {
    // Limita sessionStorage a entradas pequenas (miniaturas / URLs) para não estourar cota de ~5MB
    if (url.length > 30_000) return;
    const entry: CachedUrlEntry = { url, ts: Date.now() };
    window.sessionStorage.setItem(`${SESSION_CACHE_PREFIX}${cacheKey}`, JSON.stringify(entry));
  } catch {
    // Se sessionStorage estiver cheio, mantém memória + IndexedDB
  }
}

function setMemoryCache(cacheKey: string, url: string): void {
  if (memoryUrlCache.size >= MAX_MEMORY_URL_CACHE) {
    const oldestKey = memoryUrlCache.keys().next().value;
    if (oldestKey) memoryUrlCache.delete(oldestKey);
  }
  memoryUrlCache.set(cacheKey, { url, ts: Date.now() });
}

export function setCachedStorageUrl(
  storagePath: string,
  imageUpdatedAt: string | undefined,
  url: string
): void {
  const key = makeCacheKey(storagePath, imageUpdatedAt);
  setMemoryCache(key, url);
  saveToSessionStorage(key, url);
  void saveToIdbCache(key, url);
}

export function invalidateStoragePathCache(storagePath: string): void {
  const normalized = normalizeStoragePath(storagePath);
  if (!normalized) return;

  for (const key of Array.from(memoryUrlCache.keys())) {
    if (key.startsWith(`${normalized}::`)) {
      memoryUrlCache.delete(key);
    }
  }
  if (typeof window !== 'undefined') {
    try {
      const prefix = `${SESSION_CACHE_PREFIX}${normalized}::`;
      for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
        const k = window.sessionStorage.key(i);
        if (k && k.startsWith(prefix)) {
          window.sessionStorage.removeItem(k);
        }
      }
    } catch {
      // ignore
    }
  }
  void invalidateIdbByPath(normalized);
}

export function getCachedStorageUrlSync(
  storagePath?: string,
  imageUpdatedAt?: string
): string | null {
  if (!storagePath) return null;
  const key = makeCacheKey(storagePath, imageUpdatedAt);
  const mem = memoryUrlCache.get(key);
  if (mem && Date.now() - mem.ts <= CACHE_TTL_MS) {
    return mem.url;
  }
  const sess = getFromSessionStorage(key);
  if (sess) {
    setMemoryCache(key, sess);
    return sess;
  }
  return null;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
        resolve(reader.result);
      } else {
        reject(new Error('Falha ao codificar imagem WebP para salvamento.'));
      }
    };
    reader.onerror = () => reject(new Error('Erro ao ler dados da imagem otimizada.'));
    reader.readAsDataURL(blob);
  });
}

// ==================== RESOLVE / READ ====================
/**
 * Resolve imagem sob demanda utilizando cache em memória -> sessionStorage -> IndexedDB -> Firestore/Storage.
 * Evita leituras repetidas enquanto imageUpdatedAt não mudar.
 */
export async function resolveStorageImageUrl(
  storagePath: string,
  imageUpdatedAt?: string
): Promise<string> {
  const normalized = normalizeStoragePath(storagePath);
  if (!normalized) {
    throw new Error('Caminho de imagem vazio.');
  }

  const syncCached = getCachedStorageUrlSync(normalized, imageUpdatedAt);
  if (syncCached) return syncCached;

  const key = makeCacheKey(normalized, imageUpdatedAt);
  const existingPromise = inFlightUrlRequests.get(key);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    try {
      // 1. Verifica cache persistente no IndexedDB (0 leituras no Firestore após primeiro carregamento)
      const idbCached = await getFromIdbCache(key);
      if (idbCached) {
        setMemoryCache(key, idbCached);
        saveToSessionStorage(key, idbCached);
        return idbCached;
      }

      // 2. Coleção separada no Firestore (padrão sem Blaze)
      const parsedFs = parseFirestoreImagePath(normalized);
      if (parsedFs) {
        const snap = await getDoc(getFirestoreImageDocRef(parsedFs));
        if (!snap.exists()) {
          throw new Error('Imagem não encontrada no banco de dados.');
        }
        const data = snap.data();
        const dataUrl = typeof data?.dataUrl === 'string' ? data.dataUrl.trim() : '';
        if (!dataUrl) {
          throw new Error('Registro de imagem inválido.');
        }
        setCachedStorageUrl(normalized, imageUpdatedAt, dataUrl);
        return dataUrl;
      }

      // 3. Fallback de compatibilidade caso exista algum produto antigo salvo no Firebase Storage
      const fileRef = ref(storage, normalized);
      const downloadUrl = await getDownloadURL(fileRef);
      setCachedStorageUrl(normalized, imageUpdatedAt, downloadUrl);
      return downloadUrl;
    } finally {
      inFlightUrlRequests.delete(key);
    }
  })();

  inFlightUrlRequests.set(key, promise);
  return promise;
}

// ==================== UPLOAD / WRITE ====================
export interface UploadedProductImageResult {
  thumbnailStoragePath: string;
  imageStoragePath: string;
  imageUpdatedAt: string;
  thumbnailUrl: string;
  principalUrl: string;
}

export function formatFirebaseStorageError(err: any): Error {
  const code = String(err?.code || '');
  const rawMessage = String(err?.message || '');

  if (code === 'permission-denied') {
    return new Error(
      'Permissão negada ao salvar a imagem no Firestore. Verifique se você está conectado com sua conta.'
    );
  }
  if (code === 'resource-exhausted') {
    return new Error(
      'Cota gratuita do Firestore atingida no momento. Tente novamente mais tarde.'
    );
  }
  if (code === 'unavailable') {
    return new Error(
      'Serviço temporariamente indisponível ou sem internet. Tente novamente.'
    );
  }

  return err instanceof Error ? err : new Error(rawMessage || 'Falha ao salvar imagem do produto.');
}

/**
 * Salva thumb.webp (100x100) e principal.webp (400x400) em documentos separados
 * na coleção companies/{empresaId}/product_images — mantendo o documento do produto leve e sem Blaze.
 */
export async function uploadProductImages(
  empresaId: string,
  produtoId: string,
  processed: ProcessedProductImages
): Promise<UploadedProductImageResult> {
  if (!empresaId) {
    throw new Error('Empresa ativa não identificada. Faça login antes de enviar imagens.');
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Sem conexão com a internet para salvar a imagem do produto.');
  }

  const { thumbnailStoragePath, imageStoragePath } = buildProductImagePaths(empresaId, produtoId);
  const parsedThumb = parseFirestoreImagePath(thumbnailStoragePath);
  const parsedPrincipal = parseFirestoreImagePath(imageStoragePath);
  if (!parsedThumb || !parsedPrincipal) {
    throw new Error('Falha ao gerar referências da imagem do produto.');
  }

  const imageUpdatedAt = new Date().toISOString();

  try {
    const [thumbnailUrl, principalUrl] = await Promise.all([
      blobToDataUrl(processed.thumbBlob),
      blobToDataUrl(processed.principalBlob),
    ]);

    if (
      thumbnailUrl.length > MAX_FS_IMAGE_DATA_URL_LEN ||
      principalUrl.length > MAX_FS_IMAGE_DATA_URL_LEN
    ) {
      throw new Error(
        'A imagem otimizada ainda excede o limite de segurança por documento. Escolha uma foto mais simples.'
      );
    }

    await Promise.all([
      setDoc(getFirestoreImageDocRef(parsedThumb), {
        productId: parsedThumb.produtoId,
        companyId: parsedThumb.empresaId,
        variant: 'thumb',
        dataUrl: thumbnailUrl,
        mimeType: processed.thumbBlob.type || 'image/webp',
        bytes: processed.thumbBytes,
        width: processed.thumbWidth,
        height: processed.thumbHeight,
        updatedAt: imageUpdatedAt,
      }),
      setDoc(getFirestoreImageDocRef(parsedPrincipal), {
        productId: parsedPrincipal.produtoId,
        companyId: parsedPrincipal.empresaId,
        variant: 'principal',
        dataUrl: principalUrl,
        mimeType: processed.principalBlob.type || 'image/webp',
        bytes: processed.principalBytes,
        width: processed.principalWidth,
        height: processed.principalHeight,
        updatedAt: imageUpdatedAt,
      }),
    ]);

    invalidateStoragePathCache(thumbnailStoragePath);
    invalidateStoragePathCache(imageStoragePath);
    setCachedStorageUrl(thumbnailStoragePath, imageUpdatedAt, thumbnailUrl);
    setCachedStorageUrl(imageStoragePath, imageUpdatedAt, principalUrl);

    return {
      thumbnailStoragePath,
      imageStoragePath,
      imageUpdatedAt,
      thumbnailUrl,
      principalUrl,
    };
  } catch (err: any) {
    throw formatFirebaseStorageError(err);
  }
}

// ==================== VERIFY & DELETE ====================
/**
 * Verifica integridade das imagens otimizadas (Firestore product_images ou legado Storage)
 * antes de permitir limpeza do Base64 legado dentro do documento do produto.
 */
export async function verifyStoredProductImages(
  thumbnailStoragePath: string,
  imageStoragePath: string
): Promise<{ verified: boolean; thumbBytes: number; principalBytes: number }> {
  const parsedThumb = parseFirestoreImagePath(thumbnailStoragePath);
  const parsedPrincipal = parseFirestoreImagePath(imageStoragePath);

  if (parsedThumb && parsedPrincipal) {
    const [thumbSnap, principalSnap] = await Promise.all([
      getDoc(getFirestoreImageDocRef(parsedThumb)),
      getDoc(getFirestoreImageDocRef(parsedPrincipal)),
    ]);

    const thumbData = thumbSnap.exists() ? thumbSnap.data() : null;
    const principalData = principalSnap.exists() ? principalSnap.data() : null;
    const thumbBytes = typeof thumbData?.bytes === 'number' ? thumbData.bytes : 0;
    const principalBytes = typeof principalData?.bytes === 'number' ? principalData.bytes : 0;
    const ok =
      Boolean(thumbData?.dataUrl) &&
      Boolean(principalData?.dataUrl) &&
      thumbBytes > 0 &&
      principalBytes > 0;

    return {
      verified: ok,
      thumbBytes,
      principalBytes,
    };
  }

  // Fallback legado Firebase Storage
  const thumbRef = ref(storage, normalizeStoragePath(thumbnailStoragePath));
  const principalRef = ref(storage, normalizeStoragePath(imageStoragePath));

  const [thumbMeta, principalMeta, thumbUrl, principalUrl] = await Promise.all([
    getMetadata(thumbRef),
    getMetadata(principalRef),
    getDownloadURL(thumbRef),
    getDownloadURL(principalRef),
  ]);

  const ok =
    Boolean(thumbUrl) &&
    Boolean(principalUrl) &&
    (thumbMeta.size || 0) > 0 &&
    (principalMeta.size || 0) > 0;

  return {
    verified: ok,
    thumbBytes: thumbMeta.size || 0,
    principalBytes: principalMeta.size || 0,
  };
}

/**
 * Exclui com segurança documentos de imagem órfãos (ou arquivos legados no Storage)
 * após confirmar exclusão/substituição no produto e checar que nenhum outro produto referencia o mesmo caminho.
 */
export async function deleteStorageFilesIfUnused(
  empresaId: string,
  candidatePaths: Array<string | undefined | null>,
  isPathReferencedElsewhere: (path: string) => Promise<boolean>
): Promise<void> {
  if (!empresaId) return;

  const uniquePaths = Array.from(
    new Set(
      candidatePaths
        .map((p) => (p || '').trim())
        .filter((p) => p.length > 0 && isPathOwnedByCompany(p, empresaId))
    )
  );

  for (const path of uniquePaths) {
    try {
      const stillReferenced = await isPathReferencedElsewhere(path);
      if (stillReferenced) continue;

      const parsedFs = parseFirestoreImagePath(path);
      if (parsedFs) {
        await deleteDoc(getFirestoreImageDocRef(parsedFs));
        invalidateStoragePathCache(path);
        continue;
      }

      if (!auth.currentUser) continue;
      const fileRef = ref(storage, normalizeStoragePath(path));
      await deleteObject(fileRef);
      invalidateStoragePathCache(path);
    } catch (err: any) {
      if (err?.code !== 'storage/object-not-found' && err?.code !== 'not-found') {
        console.warn(`Aviso ao excluir imagem (${path}):`, err);
      } else {
        invalidateStoragePathCache(path);
      }
    }
  }
}
