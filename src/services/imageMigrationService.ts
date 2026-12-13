import {
  getDocs,
  query,
  orderBy,
  limit,
  startAfter,
  documentId,
  updateDoc,
  QueryDocumentSnapshot,
  DocumentData,
} from 'firebase/firestore';
import { getTenantCollection, getTenantDoc, getTenantId, updateProduct } from './firestoreService';
import { processProductImage, estimateDataUrlBytes } from '../utils/imageProcessor';
import {
  uploadProductImages,
  verifyStoredProductImages,
} from './imageStorageService';
import { safeStorage } from '../utils/storage';

const CHECKPOINT_PREFIX = 'erp_img_migration_checkpoint_';

export interface MigrationErrorEntry {
  productId: string;
  productName: string;
  error: string;
  timestamp: string;
}

export interface MigrationCheckpoint {
  companyId: string;
  lastDocId: string | null;
  processedIds: string[];
  verifiedIds: string[];
  errors: MigrationErrorEntry[];
  totalOriginalBytes: number;
  totalThumbBytes: number;
  totalPrincipalBytes: number;
  updatedAt: string;
}

export interface LegacyImageCatalogStats {
  totalProducts: number;
  pendingMigrationCount: number;
  migratedWithBackupCount: number;
  storageOptimizedCount: number;
  externalUrlCount: number;
  noImageCount: number;
  estimatedBase64Bytes: number;
}

export interface MigrationRunResult {
  processedInRun: number;
  errorsInRun: number;
  hasMore: boolean;
  checkpoint: MigrationCheckpoint;
}

function getCheckpointKey(companyId: string): string {
  return `${CHECKPOINT_PREFIX}${companyId || 'default'}`;
}

export function loadMigrationCheckpoint(companyId: string): MigrationCheckpoint {
  const key = getCheckpointKey(companyId);
  try {
    const raw = safeStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw) as MigrationCheckpoint;
      if (parsed && parsed.companyId === companyId) {
        return parsed;
      }
    }
  } catch {
    // ignore
  }
  return {
    companyId,
    lastDocId: null,
    processedIds: [],
    verifiedIds: [],
    errors: [],
    totalOriginalBytes: 0,
    totalThumbBytes: 0,
    totalPrincipalBytes: 0,
    updatedAt: new Date().toISOString(),
  };
}

export function saveMigrationCheckpoint(checkpoint: MigrationCheckpoint): void {
  try {
    safeStorage.setItem(getCheckpointKey(checkpoint.companyId), JSON.stringify(checkpoint));
  } catch {
    // ignore
  }
}

export function resetMigrationCheckpoint(companyId: string): void {
  try {
    safeStorage.removeItem(getCheckpointKey(companyId));
  } catch {
    // ignore
  }
}

/**
 * Análise somente-leitura e paginada de como as imagens estão armazenadas atualmente no Firestore.
 */
export async function analyzeLegacyCatalogImages(
  onProgress?: (scannedCount: number) => void
): Promise<LegacyImageCatalogStats> {
  const productsRef = getTenantCollection('products');
  const stats: LegacyImageCatalogStats = {
    totalProducts: 0,
    pendingMigrationCount: 0,
    migratedWithBackupCount: 0,
    storageOptimizedCount: 0,
    externalUrlCount: 0,
    noImageCount: 0,
    estimatedBase64Bytes: 0,
  };

  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
  const PAGE = 200;

  while (true) {
    const q = query(
      productsRef,
      orderBy(documentId(), 'asc'),
      ...(cursor ? [startAfter(cursor)] : []),
      limit(PAGE)
    );
    const snap = await getDocs(q);
    if (snap.empty) break;

    for (const docSnap of snap.docs) {
      const data = docSnap.data();
      stats.totalProducts += 1;
      const imgUrl = (data.imageUrl || '').trim();
      const hasStorage = Boolean(data.imageStoragePath && data.thumbnailStoragePath);
      const isBase64 = imgUrl.startsWith('data:image/');

      if (hasStorage && isBase64) {
        stats.migratedWithBackupCount += 1;
        stats.estimatedBase64Bytes += estimateDataUrlBytes(imgUrl);
      } else if (hasStorage) {
        stats.storageOptimizedCount += 1;
      } else if (isBase64) {
        stats.pendingMigrationCount += 1;
        stats.estimatedBase64Bytes += estimateDataUrlBytes(imgUrl);
      } else if (imgUrl) {
        stats.externalUrlCount += 1;
      } else {
        stats.noImageCount += 1;
      }
    }

    onProgress?.(stats.totalProducts);
    if (snap.docs.length < PAGE) break;
    cursor = snap.docs[snap.docs.length - 1];
  }

  return stats;
}

/**
 * Migra um pequeno lote de produtos com imagens Base64 para Firebase Storage (WebP 100x100 + 400x400),
 * verificando cada item após upload e permitindo retomada via checkpoint.
 * NÃO apaga Base64 antigo antes de verificar que as imagens novas funcionam.
 */
export async function runLegacyImageMigrationBatch(options: {
  companyId?: string;
  batchSize?: number;
  onItemProcessed?: (info: {
    productId: string;
    productName: string;
    status: 'migrated' | 'error' | 'skipped';
    originalBytes?: number;
    thumbBytes?: number;
    principalBytes?: number;
    error?: string;
  }) => void;
  shouldStop?: () => boolean;
}): Promise<MigrationRunResult> {
  const activeCompanyId = options.companyId || getTenantId();
  if (!activeCompanyId) {
    throw new Error('Empresa não identificada.');
  }

  const batchSize = Math.max(1, Math.min(50, options.batchSize ?? 15));
  const checkpoint = loadMigrationCheckpoint(activeCompanyId);
  const productsRef = getTenantCollection('products');

  let processedInRun = 0;
  let errorsInRun = 0;
  let scanCursorId = checkpoint.lastDocId;
  let hasMore = false;
  const SCAN_PAGE = 50;

  while (processedInRun < batchSize) {
    if (options.shouldStop?.()) {
      hasMore = true;
      break;
    }

    const q = query(
      productsRef,
      orderBy(documentId(), 'asc'),
      ...(scanCursorId ? [startAfter(scanCursorId)] : []),
      limit(SCAN_PAGE)
    );

    const snap = await getDocs(q);
    if (snap.empty) {
      hasMore = false;
      break;
    }

    for (const docSnap of snap.docs) {
      if (options.shouldStop?.() || processedInRun >= batchSize) {
        hasMore = true;
        break;
      }

      const prodId = docSnap.id;
      const data = docSnap.data();
      const imgUrl = (data.imageUrl || '').trim();
      const hasStorage = Boolean(data.imageStoragePath && data.thumbnailStoragePath);

      scanCursorId = prodId;
      checkpoint.lastDocId = prodId;

      if (!imgUrl.startsWith('data:image/') || hasStorage) {
        saveMigrationCheckpoint({ ...checkpoint, updatedAt: new Date().toISOString() });
        continue;
      }

      try {
        const processed = await processProductImage(imgUrl);
        const uploaded = await uploadProductImages(activeCompanyId, prodId, processed);
        const verification = await verifyStoredProductImages(
          uploaded.thumbnailStoragePath,
          uploaded.imageStoragePath
        );

        if (!verification.verified) {
          throw new Error('Verificação de leitura das imagens WebP falhou após o upload.');
        }

        // Atualiza apenas as referências novas preservando imageUrl antigo até limpeza explícita
        await updateProduct(prodId, {
          imageStoragePath: uploaded.imageStoragePath,
          thumbnailStoragePath: uploaded.thumbnailStoragePath,
          imageUpdatedAt: uploaded.imageUpdatedAt,
        });

        processedInRun += 1;
        if (!checkpoint.processedIds.includes(prodId)) {
          checkpoint.processedIds.push(prodId);
        }
        if (!checkpoint.verifiedIds.includes(prodId)) {
          checkpoint.verifiedIds.push(prodId);
        }
        checkpoint.totalOriginalBytes += processed.originalBytes;
        checkpoint.totalThumbBytes += processed.thumbBytes;
        checkpoint.totalPrincipalBytes += processed.principalBytes;
        checkpoint.updatedAt = new Date().toISOString();
        saveMigrationCheckpoint(checkpoint);

        options.onItemProcessed?.({
          productId: prodId,
          productName: data.name || prodId,
          status: 'migrated',
          originalBytes: processed.originalBytes,
          thumbBytes: processed.thumbBytes,
          principalBytes: processed.principalBytes,
        });
      } catch (err: any) {
        errorsInRun += 1;
        const msg = err?.message || 'Erro desconhecido na migração da imagem';
        checkpoint.errors.push({
          productId: prodId,
          productName: data.name || prodId,
          error: msg,
          timestamp: new Date().toISOString(),
        });
        checkpoint.updatedAt = new Date().toISOString();
        saveMigrationCheckpoint(checkpoint);

        options.onItemProcessed?.({
          productId: prodId,
          productName: data.name || prodId,
          status: 'error',
          error: msg,
        });
      }
    }

    if (snap.docs.length < SCAN_PAGE && processedInRun < batchSize) {
      hasMore = false;
      break;
    }
    if (processedInRun >= batchSize) {
      hasMore = true;
      break;
    }
  }

  return {
    processedInRun,
    errorsInRun,
    hasMore,
    checkpoint,
  };
}

/**
 * Remove o campo Base64 legado SOMENTE de produtos que já possuem caminhos no Storage
 * validados em tempo real (nunca antes de verificar que funcionam).
 */
export async function cleanupVerifiedLegacyBase64(options?: {
  onProgress?: (cleaned: number, skipped: number) => void;
}): Promise<{ cleaned: number; skipped: number }> {
  const productsRef = getTenantCollection('products');
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
  let cleaned = 0;
  let skipped = 0;
  const PAGE = 100;

  while (true) {
    const q = query(
      productsRef,
      orderBy(documentId(), 'asc'),
      ...(cursor ? [startAfter(cursor)] : []),
      limit(PAGE)
    );
    const snap = await getDocs(q);
    if (snap.empty) break;

    for (const docSnap of snap.docs) {
      const data = docSnap.data();
      const imgUrl = (data.imageUrl || '').trim();
      const mainPath = (data.imageStoragePath || '').trim();
      const thumbPath = (data.thumbnailStoragePath || '').trim();

      if (!imgUrl.startsWith('data:image/') || !mainPath || !thumbPath) {
        continue;
      }

      try {
        const verification = await verifyStoredProductImages(thumbPath, mainPath);
        if (verification.verified) {
          await updateDoc(getTenantDoc('products', docSnap.id), {
            imageUrl: '',
            updatedAt: new Date().toISOString(),
          });
          cleaned += 1;
        } else {
          skipped += 1;
        }
      } catch {
        skipped += 1;
      }
      options?.onProgress?.(cleaned, skipped);
    }

    if (snap.docs.length < PAGE) break;
    cursor = snap.docs[snap.docs.length - 1];
  }

  return { cleaned, skipped };
}
