import {
  ref,
  uploadBytes,
  getDownloadURL,
  deleteObject,
  getMetadata,
} from 'firebase/storage';
import { storage, auth } from './firebase';
import { Product } from '../types';
import { ProcessedProductImages } from '../utils/imageProcessor';

const SESSION_CACHE_PREFIX = 'erp_img_url_v1_';
const CACHE_TTL_MS = 12 * 60 * 60 * 1000; // 12h
const MAX_MEMORY_URL_CACHE = 2000;

interface CachedUrlEntry {
  url: string;
  ts: number;
}

const memoryUrlCache = new Map<string, CachedUrlEntry>();
const inFlightUrlRequests = new Map<string, Promise<string>>();

export function normalizeStoragePath(path: string): string {
  return path.trim().replace(/^\/+/, '');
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
    thumbnailStoragePath: `/empresas/${safeEmpresa}/produtos/${safeProduto}/thumb.webp`,
    imageStoragePath: `/empresas/${safeEmpresa}/produtos/${safeProduto}/principal.webp`,
  };
}

export function isPathOwnedByCompany(storagePath: string, empresaId: string): boolean {
  if (!storagePath || !empresaId) return false;
  const normalized = normalizeStoragePath(storagePath);
  return normalized.startsWith(`empresas/${empresaId}/`);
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
    if (Date.now() - parsed.ts > CACHE_TTL_MS) {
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
    const entry: CachedUrlEntry = { url, ts: Date.now() };
    window.sessionStorage.setItem(`${SESSION_CACHE_PREFIX}${cacheKey}`, JSON.stringify(entry));
  } catch {
    // Se sessionStorage estiver cheio, mantém apenas cache em memória
  }
}

export function setCachedStorageUrl(
  storagePath: string,
  imageUpdatedAt: string | undefined,
  url: string
): void {
  const key = makeCacheKey(storagePath, imageUpdatedAt);
  if (memoryUrlCache.size >= MAX_MEMORY_URL_CACHE) {
    const oldestKey = memoryUrlCache.keys().next().value;
    if (oldestKey) memoryUrlCache.delete(oldestKey);
  }
  memoryUrlCache.set(key, { url, ts: Date.now() });
  saveToSessionStorage(key, url);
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
    memoryUrlCache.set(key, { url: sess, ts: Date.now() });
    return sess;
  }
  return null;
}

/**
 * Resolve URL de download do Firebase Storage utilizando cache em memória + sessionStorage.
 * Evita chamadas repetidas enquanto imageUpdatedAt não mudar.
 */
export async function resolveStorageImageUrl(
  storagePath: string,
  imageUpdatedAt?: string
): Promise<string> {
  const normalized = normalizeStoragePath(storagePath);
  if (!normalized) {
    throw new Error('Caminho de imagem vazio.');
  }

  const cached = getCachedStorageUrlSync(normalized, imageUpdatedAt);
  if (cached) return cached;

  const key = makeCacheKey(normalized, imageUpdatedAt);
  const existingPromise = inFlightUrlRequests.get(key);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    try {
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

export interface UploadedProductImageResult {
  thumbnailStoragePath: string;
  imageStoragePath: string;
  imageUpdatedAt: string;
  thumbnailUrl: string;
  principalUrl: string;
}

/**
 * Faz upload de thumb.webp e principal.webp para o Firebase Storage no espaço da empresa.
 */
export async function uploadProductImages(
  empresaId: string,
  produtoId: string,
  processed: ProcessedProductImages
): Promise<UploadedProductImageResult> {
  if (!empresaId) {
    throw new Error('Empresa ativa não identificada. Faça login antes de enviar imagens.');
  }
  if (!auth.currentUser) {
    throw new Error(
      'Sessão Firebase não autenticada. Faça login com sua conta para enviar imagens ao Firebase Storage.'
    );
  }
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error('Sem conexão com a internet para enviar a imagem ao Firebase Storage.');
  }

  const { thumbnailStoragePath, imageStoragePath } = buildProductImagePaths(empresaId, produtoId);
  const imageUpdatedAt = new Date().toISOString();

  const thumbRef = ref(storage, normalizeStoragePath(thumbnailStoragePath));
  const principalRef = ref(storage, normalizeStoragePath(imageStoragePath));

  const commonCacheControl = 'private, max-age=31536000';

  await Promise.all([
    uploadBytes(thumbRef, processed.thumbBlob, {
      contentType: 'image/webp',
      cacheControl: commonCacheControl,
      customMetadata: {
        empresaId,
        produtoId,
        variant: 'thumb',
        updatedAt: imageUpdatedAt,
      },
    }),
    uploadBytes(principalRef, processed.principalBlob, {
      contentType: 'image/webp',
      cacheControl: commonCacheControl,
      customMetadata: {
        empresaId,
        produtoId,
        variant: 'principal',
        updatedAt: imageUpdatedAt,
      },
    }),
  ]);

  // Verifica que ambos os objetos existem e resolve as URLs autenticadas para aquecer o cache
  const [thumbnailUrl, principalUrl] = await Promise.all([
    getDownloadURL(thumbRef),
    getDownloadURL(principalRef),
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
}

/**
 * Verifica integridade no Storage (metadados + URL) antes de permitir limpeza do Base64 legado.
 */
export async function verifyStoredProductImages(
  thumbnailStoragePath: string,
  imageStoragePath: string
): Promise<{ verified: boolean; thumbBytes: number; principalBytes: number }> {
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
 * Exclui com segurança arquivos antigos/órfãos no Storage após confirmação no Firestore
 * e verificação de que nenhum outro produto referencia o mesmo caminho.
 */
export async function deleteStorageFilesIfUnused(
  empresaId: string,
  candidatePaths: Array<string | undefined | null>,
  isPathReferencedElsewhere: (path: string) => Promise<boolean>
): Promise<void> {
  if (!empresaId || !auth.currentUser) return;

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

      const fileRef = ref(storage, normalizeStoragePath(path));
      await deleteObject(fileRef);
      invalidateStoragePathCache(path);
    } catch (err: any) {
      if (err?.code !== 'storage/object-not-found') {
        console.warn(`Aviso ao excluir imagem no Storage (${path}):`, err);
      } else {
        invalidateStoragePathCache(path);
      }
    }
  }
}
