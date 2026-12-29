import {
  collection,
  doc,
  getDocs,
  getDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  documentId,
  onSnapshot,
  writeBatch,
  increment,
  runTransaction,
  getCountFromServer,
  getAggregateFromServer,
  sum,
  count,
  QueryDocumentSnapshot,
  DocumentData,
  QueryConstraint,
} from 'firebase/firestore';
import { db, auth } from './firebase';
import {
  Product,
  Category,
  Customer,
  Sale,
  Quote,
  QuoteStatus,
  UserProfile,
  StoreSettings,
  CartItem,
  PaymentMethod,
} from '../types';
import { safeStorage } from '../utils/storage';
import { formatTitleCase } from '../utils/formatters';
import { filterProductsSemantically, parseSearchQuery } from '../utils/semanticSearch';
import {
  deleteStorageFilesIfUnused,
  clearAllCachedProductImages,
  PRODUCT_IMAGES_COLLECTION,
} from './imageStorageService';

// ==================== STRUCTURED ERROR HANDLING ====================
export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function logFirestoreError(error: unknown, operationType: OperationType, path: string | null): FirestoreErrorInfo {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.warn('Firestore Error:', JSON.stringify(errInfo));
  return errInfo;
}

const isMissingIndexError = (err: any): boolean => {
  const code = err?.code || '';
  const msg = (err?.message || '').toLowerCase();
  return code === 'failed-precondition' || msg.includes('requires an index') || msg.includes('index');
};

// ==================== STORAGE KEYS & EVENT SYSTEM ====================
let currentTenantId: string =
  typeof window !== 'undefined' ? safeStorage.getItem('pdv_current_tenant_id') || '' : '';

const MAX_LOCAL_STORAGE_PRODUCTS = 250;

// In-memory product cache keyed by product.id for the active tenant (avoids localStorage quota limits)
const productMemoryCache = new Map<string, Product>();
const categoryCountCache = new Map<string, { count: number; ts: number }>();
const CATEGORY_COUNT_TTL_MS = 45_000;

export type ProductMutationEvent =
  | { type: 'created'; product: Product }
  | { type: 'updated'; product: Product }
  | { type: 'deleted'; productId: string }
  | { type: 'stock_adjusted'; productId: string; delta: number; newStock?: number; updatedAt: string }
  | { type: 'cleared' };

type ProductMutationListener = (event: ProductMutationEvent) => void;
const productMutationListeners = new Set<ProductMutationListener>();

export const subscribeProductMutations = (listener: ProductMutationListener): (() => void) => {
  productMutationListeners.add(listener);
  return () => {
    productMutationListeners.delete(listener);
  };
};

const emitProductMutation = (event: ProductMutationEvent) => {
  categoryCountCache.clear();
  productMutationListeners.forEach((listener) => {
    try {
      listener(event);
    } catch (err) {
      console.warn('Erro em listener de mutação de produto:', err);
    }
  });
};

export const setTenantId = (tenantId: string) => {
  if (currentTenantId !== tenantId) {
    productMemoryCache.clear();
    categoryCountCache.clear();
  }
  currentTenantId = tenantId;
  if (typeof window !== 'undefined') {
    if (tenantId) {
      safeStorage.setItem('pdv_current_tenant_id', tenantId);
    } else {
      safeStorage.removeItem('pdv_current_tenant_id');
    }
    notifyLocalDataChange('tenant_changed', tenantId);
  }
};

export const getTenantId = (): string => currentTenantId;

export const getScopedKey = (baseKey: string): string => {
  if (currentTenantId) {
    return `erp_pdv_${currentTenantId}_${baseKey}`;
  }
  return `erp_pdv_${baseKey}`;
};

export const getTenantPath = (subcol: string): string => {
  return currentTenantId ? `companies/${currentTenantId}/${subcol}` : subcol;
};

export const getTenantCollection = (subcol: string) => {
  if (currentTenantId) {
    return collection(db, 'companies', currentTenantId, subcol);
  }
  return collection(db, subcol);
};

export const getTenantDoc = (subcol: string, docId: string) => {
  if (currentTenantId) {
    return doc(db, 'companies', currentTenantId, subcol, docId);
  }
  return doc(db, subcol, docId);
};

export const STORAGE_KEYS = {
  PRODUCTS: 'products',
  CATEGORIES: 'categories',
  CUSTOMERS: 'customers',
  SALES: 'sales',
  QUOTES: 'quotes',
  USERS: 'users',
  SETTINGS: 'settings',
};

const notifyLocalDataChange = (key: string, data: any) => {
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent('pdv_local_sync_event', {
          detail: { key, data },
        })
      );
    } catch {}
  }
};

export const getStoredData = <T>(key: string, fallback: T): T => {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = safeStorage.getItem(key);
    if (raw !== null && raw !== undefined) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(fallback)) {
        if (Array.isArray(parsed)) return parsed as unknown as T;
      } else if (parsed && typeof parsed === 'object') {
        return { ...fallback, ...parsed };
      }
    }
  } catch (err) {
    console.warn(`Erro ao ler storage para ${key}:`, err);
  }
  return fallback;
};

export const setStoredData = <T>(key: string, data: T): void => {
  if (typeof window === 'undefined') return;
  try {
    // Guard against storing massive catalogs in localStorage (exceeds 5MB quota & blocks UI)
    if (key.endsWith(`_${STORAGE_KEYS.PRODUCTS}`) && Array.isArray(data) && data.length > MAX_LOCAL_STORAGE_PRODUCTS) {
      const compactSlice = data.slice(0, MAX_LOCAL_STORAGE_PRODUCTS);
      safeStorage.setItem(key, JSON.stringify(compactSlice));
      notifyLocalDataChange(key, data);
      return;
    }
    safeStorage.setItem(key, JSON.stringify(data));
    notifyLocalDataChange(key, data);
  } catch (err) {
    console.warn(`Erro ao salvar storage para ${key}:`, err);
  }
};

// Auto-clean any old test/demo data from browser local storage
if (typeof window !== 'undefined') {
  try {
    const WIPE_KEY = 'erp_pdv_reset_clean_v3';
    if (!safeStorage.getItem(WIPE_KEY)) {
      safeStorage.removeItem(STORAGE_KEYS.PRODUCTS);
      safeStorage.removeItem(STORAGE_KEYS.CATEGORIES);
      safeStorage.removeItem(STORAGE_KEYS.CUSTOMERS);
      safeStorage.removeItem(STORAGE_KEYS.SALES);
      safeStorage.removeItem(STORAGE_KEYS.QUOTES);
      safeStorage.removeItem('pdv_cart_items');
      safeStorage.removeItem('pdv_current_discount');
      safeStorage.removeItem('pdv_applied_customer_id');
      safeStorage.setItem(WIPE_KEY, 'true');
    }
  } catch {}
}

// ==================== INITIAL CLEAN DATA ====================
export const DEFAULT_CATEGORIES: Category[] = [];
export const DEFAULT_PRODUCTS: Product[] = [];

export const DEFAULT_CUSTOMERS: Customer[] = [
  {
    id: 'cust-balcao',
    name: 'Consumidor Final (Balcão)',
    phone: '',
    email: '',
    document: '',
    notes: 'Cliente padrão para vendas rápidas no balcão',
  },
];

export const DEFAULT_USERS: UserProfile[] = [
  {
    id: 'user-admin',
    name: 'Administrador',
    email: 'admin@sistema.com',
    role: 'admin',
    active: true,
    pin: '1234',
    createdAt: new Date().toISOString(),
  },
];

export const DEFAULT_STORE_SETTINGS: StoreSettings = {
  storeName: 'Meu Estabelecimento',
  cnpj: '',
  phone: '',
  address: '',
  pixKey: '',
  pixKeyType: 'random',
  receiptFooter: 'Obrigado pela preferência! Volte sempre.',
};

export const DEFAULT_SALES: Sale[] = [];
export const DEFAULT_QUOTES: Quote[] = [];

// Read initial stored values synchronously
export const normalizeProduct = (p: any, fallbackIndex = 0): Product => ({
  id: p.id || `prod-${Date.now()}-${fallbackIndex}`,
  name: p.name || 'Produto',
  code: p.code || `#${(10001 + fallbackIndex).toString()}`,
  barcode: p.barcode || '',
  categoryId: p.categoryId || '',
  categoryName: p.categoryName || '',
  price: typeof p.price === 'number' ? p.price : Number(p.price) || 0,
  costPrice: typeof p.costPrice === 'number' ? p.costPrice : Number(p.costPrice) || 0,
  stock:
    typeof p.stock === 'number'
      ? p.stock
      : p.stock !== undefined && p.stock !== null && !isNaN(Number(p.stock)) && p.stock !== ''
      ? Number(p.stock)
      : 0,
  minStock:
    typeof p.minStock === 'number'
      ? p.minStock
      : p.minStock !== undefined && p.minStock !== null && !isNaN(Number(p.minStock)) && p.minStock !== ''
      ? Number(p.minStock)
      : 0,
  unit: p.unit || 'UN',
  imageUrl: p.imageUrl || '',
  imageStoragePath: p.imageStoragePath || '',
  thumbnailStoragePath: p.thumbnailStoragePath || '',
  imageUpdatedAt: p.imageUpdatedAt || '',
  createdAt: p.createdAt || new Date().toISOString(),
  updatedAt: p.updatedAt || new Date().toISOString(),
});

const cacheProduct = (p: Product, force = false): Product => {
  const existing = productMemoryCache.get(p.id);
  if (!force && existing && existing.updatedAt && p.updatedAt && existing.updatedAt > p.updatedAt) {
    return existing;
  }
  productMemoryCache.set(p.id, p);
  return p;
};

const cacheProductsList = (items: Product[]): Product[] => {
  return items.map((p) => cacheProduct(p));
};

export const getCachedProduct = (id: string): Product | undefined => {
  return productMemoryCache.get(id);
};

export const getStoredProducts = (): Product[] => {
  const list = getStoredData(getScopedKey(STORAGE_KEYS.PRODUCTS), DEFAULT_PRODUCTS);
  const normalized = (Array.isArray(list) ? list : []).map((p, idx) => normalizeProduct(p, idx));
  return cacheProductsList(normalized);
};

export const getStoredCategories = (): Category[] => {
  const list = getStoredData(getScopedKey(STORAGE_KEYS.CATEGORIES), DEFAULT_CATEGORIES);
  return Array.isArray(list) ? list : [];
};
export const getStoredCustomers = (): Customer[] => {
  const list = getStoredData(getScopedKey(STORAGE_KEYS.CUSTOMERS), DEFAULT_CUSTOMERS);
  return Array.isArray(list) ? list : DEFAULT_CUSTOMERS;
};
export const getStoredSales = (): Sale[] => {
  const list = getStoredData(getScopedKey(STORAGE_KEYS.SALES), DEFAULT_SALES);
  return Array.isArray(list) ? list : [];
};
export const getStoredQuotes = (): Quote[] => {
  const list = getStoredData(getScopedKey(STORAGE_KEYS.QUOTES), DEFAULT_QUOTES);
  return Array.isArray(list) ? list : [];
};
export const getStoredUsers = (): UserProfile[] => {
  const list = getStoredData(getScopedKey(STORAGE_KEYS.USERS), DEFAULT_USERS);
  return Array.isArray(list) ? list : DEFAULT_USERS;
};
export const getStoredSettings = (): StoreSettings =>
  getStoredData(getScopedKey(STORAGE_KEYS.SETTINGS), DEFAULT_STORE_SETTINGS);

// Helper to clean objects for Firestore
export const cleanFirestoreData = (obj: any): any => {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj !== 'object') return obj;
  if (obj instanceof Date) return obj;
  if (Array.isArray(obj)) {
    return obj.map((item) => cleanFirestoreData(item)).filter((item) => item !== undefined);
  }

  const result: Record<string, any> = {};
  for (const key of Object.keys(obj)) {
    const val = obj[key];
    if (val !== undefined) {
      result[key] = cleanFirestoreData(val);
    }
  }
  return result;
};

// ==================== PAGINATED & OPTIMIZED PRODUCT QUERIES ====================
export interface ProductsPageParams {
  pageSize?: number;
  cursor?: QueryDocumentSnapshot<DocumentData> | null;
  localOffset?: number;
  categoryId?: string;
  searchTerm?: string;
  lowStockOnly?: boolean;
  searchCursorMode?: 'prefix' | 'scan';
  searchNamePrefix?: string;
}

export interface ProductsPageResult {
  items: Product[];
  lastDoc: QueryDocumentSnapshot<DocumentData> | null;
  nextLocalOffset: number;
  hasMore: boolean;
  source: 'firestore' | 'local';
  searchCursorMode?: 'prefix' | 'scan';
  searchNamePrefix?: string;
}

const buildNameSearchVariants = (raw: string): string[] => {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const title = formatTitleCase(trimmed);
  const sentence = trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase();
  const upper = trimmed.toUpperCase();
  const lower = trimmed.toLowerCase();

  return Array.from(new Set([trimmed, title, sentence, upper, lower])).filter(Boolean);
};

const buildCodeSearchVariants = (raw: string): string[] => {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  const withoutHash = trimmed.replace(/^#+/, '');
  const withHash = `#${withoutHash}`;
  return Array.from(
    new Set([trimmed, withHash, withoutHash, withHash.toUpperCase(), withoutHash.toUpperCase()])
  ).filter(Boolean);
};

const runBoundedProductQueryWithCategoryFallback = async (
  buildConstraints: (
    includeCategory: boolean,
    overrideCursor?: QueryDocumentSnapshot<DocumentData> | null,
    overrideLimit?: number
  ) => QueryConstraint[],
  categoryId: string,
  pageSize: number,
  initialCursor: QueryDocumentSnapshot<DocumentData> | null = null
): Promise<{
  docs: QueryDocumentSnapshot<DocumentData>[];
  rawDocsCount: number;
  usedFallback?: boolean;
  fallbackLastCursor?: QueryDocumentSnapshot<DocumentData> | null;
  fallbackExhausted?: boolean;
}> => {
  const productsRef = getTenantCollection('products');
  const hasCategory = Boolean(categoryId && categoryId !== 'all');

  try {
    const q = query(productsRef, ...buildConstraints(hasCategory, initialCursor, undefined));
    const snap = await getDocs(q);
    return { docs: snap.docs, rawDocsCount: snap.docs.length, usedFallback: false };
  } catch (err: any) {
    if (hasCategory && isMissingIndexError(err)) {
      console.warn(
        '[Firestore] Índice composto com categoryId ainda não criado. Aplicando varredura paginada:',
        err?.message
      );
      const collected: QueryDocumentSnapshot<DocumentData>[] = [];
      let scanCursor = initialCursor;
      let totalRaw = 0;
      let exhausted = false;
      const batchLimit = Math.max(pageSize * 3, 150);
      const MAX_FALLBACK_BATCHES = 20;

      for (let b = 0; b < MAX_FALLBACK_BATCHES; b++) {
        const qFallback = query(productsRef, ...buildConstraints(false, scanCursor, batchLimit));
        const snap = await getDocs(qFallback);
        totalRaw += snap.docs.length;

        if (snap.docs.length === 0) {
          exhausted = true;
          break;
        }

        for (let i = 0; i < snap.docs.length; i++) {
          const d = snap.docs[i];
          if (d.data()?.categoryId === categoryId) {
            collected.push(d);
            scanCursor = d;
            if (collected.length >= pageSize + 1) {
              return {
                docs: collected,
                rawDocsCount: totalRaw,
                usedFallback: true,
                fallbackLastCursor: collected[pageSize - 1],
                fallbackExhausted: false,
              };
            }
          } else {
            scanCursor = d;
          }
        }

        if (snap.docs.length < batchLimit) {
          exhausted = true;
          break;
        }
      }

      return {
        docs: collected,
        rawDocsCount: totalRaw,
        usedFallback: true,
        fallbackLastCursor: exhausted ? null : scanCursor,
        fallbackExhausted: exhausted,
      };
    }
    throw err;
  }
};

/**
 * Fetches a single page (default 50) of products from Firestore using deterministic cursors (startAfter + limit).
 * Supports infinite scroll across full catalog, category filters, low-stock filters, and semantic/code/barcode search.
 * Falls back cleanly to localStorage only when offline/demo and Firestore has no records.
 */
export const fetchProductsPage = async ({
  pageSize = 50,
  cursor = null,
  localOffset = 0,
  categoryId = 'all',
  searchTerm = '',
  lowStockOnly = false,
  searchCursorMode = 'prefix',
  searchNamePrefix,
}: ProductsPageParams = {}): Promise<ProductsPageResult> => {
  const trimmedSearch = searchTerm.trim();
  const productsRef = getTenantCollection('products');

  // Helper for local/offline paginated fallback
  const serveLocalFallback = (): ProductsPageResult => {
    let list = getStoredProducts();
    if (trimmedSearch) {
      list = filterProductsSemantically(list, trimmedSearch);
    }
    if (categoryId && categoryId !== 'all') {
      list = list.filter((p) => p.categoryId === categoryId);
    }
    if (lowStockOnly) {
      list = list.filter((p) => p.stock <= p.minStock);
    }
    list = [...list].sort((a, b) => {
      const cmp = (a.name || '').localeCompare(b.name || '', 'pt-BR');
      return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
    });
    const slice = list.slice(localOffset, localOffset + pageSize);
    const hasMore = localOffset + pageSize < list.length;
    cacheProductsList(slice);
    return {
      items: slice,
      lastDoc: null,
      nextLocalOffset: localOffset + slice.length,
      hasMore,
      source: 'local',
    };
  };

  try {
    // 1. SEARCH MODE (Name, Internal Code, Barcode, Semantic Price, or Full-Catalog Scan)
    if (trimmedSearch) {
      const parsedSemantic = parseSearchQuery(trimmedSearch);

      // Helper for bounded progressive scan across Firestore (finds middle-word, unaccented, and fuzzy matches across entire catalog)
      const runProgressiveSearchScan = async (
        startCursor: QueryDocumentSnapshot<DocumentData> | null,
        existingMap: Map<string, Product>,
        maxBatches: number
      ): Promise<{
        addedItems: Product[];
        lastScannedSnap: QueryDocumentSnapshot<DocumentData> | null;
        exhausted: boolean;
      }> => {
        const addedItems: Product[] = [];
        let scanCursor = startCursor;
        let lastScannedSnap: QueryDocumentSnapshot<DocumentData> | null = null;
        let exhausted = false;
        const scanBatchSize = 200;

        for (let b = 0; b < maxBatches; b++) {
          const { docs } = await runBoundedProductQueryWithCategoryFallback(
            (withCat, overrideCursor, overrideLimit) => {
              const c: QueryConstraint[] = [];
              if (withCat) c.push(where('categoryId', '==', categoryId));
              const activeCursor = overrideCursor !== undefined ? overrideCursor : scanCursor;
              c.push(
                orderBy('name', 'asc'),
                orderBy(documentId(), 'asc'),
                ...(activeCursor ? [startAfter(activeCursor)] : []),
                limit(overrideLimit || scanBatchSize)
              );
              return c;
            },
            categoryId,
            scanBatchSize,
            scanCursor
          );

          if (docs.length === 0) {
            exhausted = true;
            break;
          }

          for (let i = 0; i < docs.length; i++) {
            const d = docs[i];
            lastScannedSnap = d;
            scanCursor = d;

            if (existingMap.has(d.id)) continue;
            const prod = normalizeProduct({ id: d.id, ...d.data() }, i);
            if (categoryId !== 'all' && prod.categoryId !== categoryId) continue;
            if (lowStockOnly && prod.stock > prod.minStock) continue;

            if (filterProductsSemantically([prod], trimmedSearch).length > 0) {
              existingMap.set(prod.id, prod);
              addedItems.push(prod);
              if (existingMap.size >= pageSize) {
                return {
                  addedItems,
                  lastScannedSnap,
                  exhausted: false,
                };
              }
            }
          }

          if (docs.length < scanBatchSize) {
            exhausted = true;
            break;
          }
        }

        return {
          addedItems,
          lastScannedSnap,
          exhausted,
        };
      };

      // Subsequent pages of search using Firestore cursor
      if (cursor) {
        if (searchCursorMode === 'scan') {
          const scanMap = new Map<string, Product>();
          const { addedItems, lastScannedSnap, exhausted } = await runProgressiveSearchScan(
            cursor,
            scanMap,
            10
          );
          const cached = cacheProductsList(addedItems);
          return {
            items: cached,
            lastDoc: !exhausted && lastScannedSnap ? lastScannedSnap : null,
            nextLocalOffset: 0,
            hasMore: !exhausted && Boolean(lastScannedSnap),
            source: 'firestore',
            searchCursorMode: 'scan',
          };
        }

        const activePrefix = searchNamePrefix || buildNameSearchVariants(trimmedSearch)[0] || trimmedSearch;
        const { docs, usedFallback, fallbackLastCursor, fallbackExhausted } =
          await runBoundedProductQueryWithCategoryFallback(
            (withCat, overrideCursor, overrideLimit) => {
              const c: QueryConstraint[] = [];
              if (withCat) c.push(where('categoryId', '==', categoryId));
              const activeCursor = overrideCursor !== undefined ? overrideCursor : cursor;
              c.push(
                where('name', '>=', activePrefix),
                where('name', '<=', activePrefix + '\uf8ff'),
                orderBy('name', 'asc'),
                orderBy(documentId(), 'asc'),
                ...(activeCursor ? [startAfter(activeCursor)] : []),
                limit(overrideLimit || pageSize + 1)
              );
              return c;
            },
            categoryId,
            pageSize,
            cursor
          );

        const hasMore = usedFallback ? !fallbackExhausted && docs.length > pageSize : docs.length > pageSize;
        const pageDocs = docs.slice(0, pageSize);
        let items = pageDocs.map((d, idx) => normalizeProduct({ id: d.id, ...d.data() }, idx));
        if (lowStockOnly) {
          items = items.filter((p) => p.stock <= p.minStock);
        }
        cacheProductsList(items);

        const nextDoc = hasMore
          ? usedFallback
            ? fallbackLastCursor || (pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null)
            : pageDocs.length > 0
            ? pageDocs[pageDocs.length - 1]
            : null
          : null;

        return {
          items,
          lastDoc: nextDoc,
          nextLocalOffset: 0,
          hasMore: hasMore && Boolean(nextDoc),
          source: 'firestore',
          searchCursorMode: 'prefix',
          searchNamePrefix: activePrefix,
        };
      }

      // Page 1 of search: query name variants, code variants, barcode, and semantic price in parallel
      const resultMap = new Map<string, Product>();
      const queryPromises: Array<Promise<{ type: string; docs: QueryDocumentSnapshot<DocumentData>[] }>> = [];

      // 1a. Semantic price queries if detected (e.g. "> 50" or "< 100")
      if (parsedSemantic.minAmount !== undefined || parsedSemantic.maxAmount !== undefined) {
        queryPromises.push(
          runBoundedProductQueryWithCategoryFallback(
            (withCat, overrideCursor, overrideLimit) => {
              const c: QueryConstraint[] = [];
              if (withCat) c.push(where('categoryId', '==', categoryId));
              if (parsedSemantic.minAmount !== undefined) c.push(where('price', '>=', parsedSemantic.minAmount));
              if (parsedSemantic.maxAmount !== undefined) c.push(where('price', '<=', parsedSemantic.maxAmount));
              if (overrideCursor) c.push(startAfter(overrideCursor));
              c.push(orderBy('price', 'asc'), orderBy(documentId(), 'asc'), limit(overrideLimit || pageSize + 1));
              return c;
            },
            categoryId,
            pageSize
          ).then((r) => ({ type: 'price', docs: r.docs }))
        );
      }

      const tokenQuery = parsedSemantic.residualTokens.join(' ').trim() || trimmedSearch;

      // 1b. Exact Barcode match
      queryPromises.push(
        getDocs(
          query(
            productsRef,
            ...(categoryId !== 'all' ? [where('categoryId', '==', categoryId)] : []),
            where('barcode', '==', tokenQuery),
            limit(10)
          )
        )
          .catch(() => getDocs(query(productsRef, where('barcode', '==', tokenQuery), limit(10))))
          .then((snap) => ({ type: 'barcode_exact', docs: snap.docs }))
      );

      // 1c. Barcode prefix range match
      if (/^[0-9A-Za-z-]+$/.test(tokenQuery) && tokenQuery.length >= 2) {
        queryPromises.push(
          runBoundedProductQueryWithCategoryFallback(
            (withCat, overrideCursor, overrideLimit) => {
              const c: QueryConstraint[] = [];
              if (withCat) c.push(where('categoryId', '==', categoryId));
              c.push(
                where('barcode', '>=', tokenQuery),
                where('barcode', '<=', tokenQuery + '\uf8ff'),
                orderBy('barcode', 'asc'),
                orderBy(documentId(), 'asc'),
                ...(overrideCursor ? [startAfter(overrideCursor)] : []),
                limit(overrideLimit || pageSize)
              );
              return c;
            },
            categoryId,
            pageSize
          )
            .catch(() => ({ docs: [] as QueryDocumentSnapshot<DocumentData>[] }))
            .then((r) => ({ type: 'barcode_prefix', docs: r.docs }))
        );
      }

      // 1d. Internal Code (`code`) prefix/exact queries (with & without #)
      const codeVariants = buildCodeSearchVariants(tokenQuery);
      for (const codeVar of codeVariants.slice(0, 3)) {
        queryPromises.push(
          runBoundedProductQueryWithCategoryFallback(
            (withCat, overrideCursor, overrideLimit) => {
              const c: QueryConstraint[] = [];
              if (withCat) c.push(where('categoryId', '==', categoryId));
              c.push(
                where('code', '>=', codeVar),
                where('code', '<=', codeVar + '\uf8ff'),
                orderBy('code', 'asc'),
                orderBy(documentId(), 'asc'),
                ...(overrideCursor ? [startAfter(overrideCursor)] : []),
                limit(overrideLimit || pageSize)
              );
              return c;
            },
            categoryId,
            pageSize
          )
            .catch(() => ({ docs: [] as QueryDocumentSnapshot<DocumentData>[] }))
            .then((r) => ({ type: 'code', docs: r.docs }))
        );
      }

      // 1e. Name prefix queries (typed, TitleCase, sentence, uppercase, lowercase)
      const nameVariants = buildNameSearchVariants(tokenQuery);
      let winningNameVariant: string | undefined;
      let winningNameDocs: QueryDocumentSnapshot<DocumentData>[] = [];
      let winningNameCursor: QueryDocumentSnapshot<DocumentData> | null = null;
      let winningNameHasMore = false;

      for (let i = 0; i < nameVariants.length; i++) {
        const nameVar = nameVariants[i];
        queryPromises.push(
          runBoundedProductQueryWithCategoryFallback(
            (withCat, overrideCursor, overrideLimit) => {
              const c: QueryConstraint[] = [];
              if (withCat) c.push(where('categoryId', '==', categoryId));
              c.push(
                where('name', '>=', nameVar),
                where('name', '<=', nameVar + '\uf8ff'),
                orderBy('name', 'asc'),
                orderBy(documentId(), 'asc'),
                ...(overrideCursor ? [startAfter(overrideCursor)] : []),
                limit(overrideLimit || pageSize + 1)
              );
              return c;
            },
            categoryId,
            pageSize
          )
            .catch(() => ({
              docs: [] as QueryDocumentSnapshot<DocumentData>[],
              usedFallback: false,
              fallbackLastCursor: null,
              fallbackExhausted: true,
            }))
            .then((r) => {
              const hasMoreThis = r.usedFallback
                ? !r.fallbackExhausted && r.docs.length > pageSize
                : r.docs.length > pageSize;
              if (
                r.docs.length > winningNameDocs.length ||
                (hasMoreThis && !winningNameHasMore)
              ) {
                winningNameVariant = nameVar;
                winningNameDocs = r.docs;
                winningNameHasMore = hasMoreThis;
                winningNameCursor = hasMoreThis
                  ? r.usedFallback
                    ? r.fallbackLastCursor || (r.docs.length >= pageSize ? r.docs[pageSize - 1] : null)
                    : r.docs.length >= pageSize
                    ? r.docs[pageSize - 1]
                    : null
                  : null;
              }
              return { type: 'name', docs: r.docs };
            })
        );
      }

      const queryResults = await Promise.all(queryPromises);

      queryResults.forEach(({ docs }) => {
        docs.forEach((docSnap) => {
          if (!resultMap.has(docSnap.id)) {
            const prod = normalizeProduct({ id: docSnap.id, ...docSnap.data() });
            resultMap.set(docSnap.id, prod);
          }
        });
      });

      // Apply category, lowStock & semantic price post-filters on prefix results
      for (const [id, p] of Array.from(resultMap.entries())) {
        if (categoryId && categoryId !== 'all' && p.categoryId !== categoryId) {
          resultMap.delete(id);
          continue;
        }
        if (lowStockOnly && p.stock > p.minStock) {
          resultMap.delete(id);
          continue;
        }
        if (parsedSemantic.minAmount !== undefined && p.price < parsedSemantic.minAmount) {
          resultMap.delete(id);
          continue;
        }
        if (parsedSemantic.maxAmount !== undefined && p.price > parsedSemantic.maxAmount) {
          resultMap.delete(id);
        }
      }

      // If fast indexed prefix/code/barcode queries already found a full page with a valid prefix cursor
      if (winningNameHasMore && winningNameCursor) {
        const items = Array.from(resultMap.values()).sort((a, b) => {
          const cmp = (a.name || '').localeCompare(b.name || '', 'pt-BR');
          return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
        });
        const sliced = cacheProductsList(items.slice(0, pageSize));
        return {
          items: sliced,
          lastDoc: winningNameCursor,
          nextLocalOffset: 0,
          hasMore: true,
          source: 'firestore',
          searchCursorMode: 'prefix',
          searchNamePrefix: winningNameVariant,
        };
      }

      // If fast queries found fewer than pageSize matches, run progressive scan across Firestore
      // so middle-word, unaccented, or fuzzy terms still search ALL products (not only loaded ones)
      let scanLastDoc: QueryDocumentSnapshot<DocumentData> | null = null;
      let scanExhausted = true;
      if (resultMap.size < pageSize) {
        let scanCursor: QueryDocumentSnapshot<DocumentData> | null = null;
        for (let pass = 0; pass < 4; pass++) {
          const scanResult = await runProgressiveSearchScan(scanCursor, resultMap, 12);
          scanLastDoc = scanResult.lastScannedSnap;
          scanExhausted = scanResult.exhausted;
          scanCursor = scanResult.lastScannedSnap;
          if (scanExhausted || resultMap.size > 0 || !scanCursor) break;
        }
      }

      // Also check cached products in memory for semantic matches when local fallback might apply
      if (productMemoryCache.size > 0 && resultMap.size === 0 && scanExhausted) {
        const cachedMatches = filterProductsSemantically(
          Array.from(productMemoryCache.values()),
          trimmedSearch
        );
        cachedMatches.forEach((prod) => {
          if (categoryId && categoryId !== 'all' && prod.categoryId !== categoryId) return;
          if (lowStockOnly && prod.stock > prod.minStock) return;
          if (!resultMap.has(prod.id)) {
            resultMap.set(prod.id, prod);
          }
        });
      }

      // If Firestore had nothing AND local storage has items (pure offline/demo fallback)
      if (resultMap.size === 0 && getStoredProducts().length > 0) {
        return serveLocalFallback();
      }

      const items = Array.from(resultMap.values()).sort((a, b) => {
        const cmp = (a.name || '').localeCompare(b.name || '', 'pt-BR');
        return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
      });

      const hasMoreScan = !scanExhausted && Boolean(scanLastDoc);
      const finalItems = cacheProductsList(hasMoreScan ? items.slice(0, pageSize) : items);

      return {
        items: finalItems,
        lastDoc: hasMoreScan ? scanLastDoc : null,
        nextLocalOffset: 0,
        hasMore: hasMoreScan,
        source: 'firestore',
        searchCursorMode: hasMoreScan ? 'scan' : 'prefix',
        searchNamePrefix: winningNameVariant,
      };
    }

    // 2. LOW STOCK ONLY MODE (Paginated scan ordered by stock ascending)
    if (lowStockOnly) {
      const collected: Product[] = [];
      let scanCursor = cursor;
      let lastScannedSnap: QueryDocumentSnapshot<DocumentData> | null = null;
      let pageEndSnap: QueryDocumentSnapshot<DocumentData> | null = null;
      let exhausted = false;
      const MAX_BATCHES = 5;

      for (let b = 0; b < MAX_BATCHES; b++) {
        const batchSize = Math.max(pageSize * 2, 100);
        const { docs } = await runBoundedProductQueryWithCategoryFallback(
          (withCat, overrideCursor, overrideLimit) => {
            const c: QueryConstraint[] = [];
            if (withCat) c.push(where('categoryId', '==', categoryId));
            const activeCursor = overrideCursor !== undefined ? overrideCursor : scanCursor;
            c.push(
              orderBy('stock', 'asc'),
              orderBy(documentId(), 'asc'),
              ...(activeCursor ? [startAfter(activeCursor)] : []),
              limit(overrideLimit || batchSize)
            );
            return c;
          },
          categoryId,
          batchSize,
          scanCursor
        );

        if (docs.length === 0) {
          exhausted = true;
          break;
        }

        for (let i = 0; i < docs.length; i++) {
          const d = docs[i];
          const prod = normalizeProduct({ id: d.id, ...d.data() }, i);
          if (categoryId !== 'all' && prod.categoryId !== categoryId) {
            scanCursor = d;
            continue;
          }

          if (prod.stock <= prod.minStock) {
            collected.push(prod);
            scanCursor = d;
            if (collected.length <= pageSize) {
              pageEndSnap = d;
              lastScannedSnap = d;
            }
            if (collected.length >= pageSize + 1) break;
          } else {
            lastScannedSnap = d;
            scanCursor = d;
          }
        }

        if (collected.length >= pageSize + 1) break;
        if (docs.length < batchSize) {
          exhausted = true;
          break;
        }
      }

      if (collected.length === 0 && !cursor && getStoredProducts().length > 0) {
        return serveLocalFallback();
      }

      const hasMore = !exhausted && (collected.length > pageSize || Boolean(lastScannedSnap));
      const pageItems = cacheProductsList(collected.slice(0, pageSize));
      const nextCursor = hasMore ? (collected.length > pageSize ? pageEndSnap : lastScannedSnap) : null;

      return {
        items: pageItems,
        lastDoc: nextCursor,
        nextLocalOffset: 0,
        hasMore: hasMore && Boolean(nextCursor),
        source: 'firestore',
      };
    }

    // 3. STANDARD DETERMINISTIC PAGINATED BROWSE & CATEGORY FILTER (limit 50 + startAfter)
    const { docs, usedFallback, fallbackLastCursor, fallbackExhausted } =
      await runBoundedProductQueryWithCategoryFallback(
        (withCat, overrideCursor, overrideLimit) => {
          const c: QueryConstraint[] = [];
          if (withCat) c.push(where('categoryId', '==', categoryId));
          const activeCursor = overrideCursor !== undefined ? overrideCursor : cursor;
          c.push(
            orderBy('name', 'asc'),
            orderBy(documentId(), 'asc'),
            ...(activeCursor ? [startAfter(activeCursor)] : []),
            limit(overrideLimit || pageSize + 1)
          );
          return c;
        },
        categoryId,
        pageSize,
        cursor
      );

    // If Firestore returned 0 docs on page 1 AND local storage has fallback items (demo/offline)
    if (docs.length === 0 && !cursor && getStoredProducts().length > 0) {
      return serveLocalFallback();
    }

    const hasMore = usedFallback ? !fallbackExhausted && docs.length > pageSize : docs.length > pageSize;
    const pageDocs = docs.slice(0, pageSize);
    const items = cacheProductsList(
      pageDocs.map((d, idx) => normalizeProduct({ id: d.id, ...d.data() }, idx))
    );

    const nextCursor = hasMore
      ? usedFallback
        ? fallbackLastCursor || (pageDocs.length > 0 ? pageDocs[pageDocs.length - 1] : null)
        : pageDocs.length > 0
        ? pageDocs[pageDocs.length - 1]
        : null
      : null;

    return {
      items,
      lastDoc: nextCursor,
      nextLocalOffset: 0,
      hasMore: hasMore && Boolean(nextCursor),
      source: 'firestore',
    };
  } catch (err) {
    logFirestoreError(err, OperationType.LIST, getTenantPath('products'));
    return serveLocalFallback();
  }
};

/**
 * Direct O(1) Firestore lookup by exact barcode or internal code (works across 50,000+ products
 * even when the target product is not in the currently displayed 50-item page).
 */
export const lookupProductByBarcodeOrCode = async (rawCode: string): Promise<Product | null> => {
  const clean = rawCode.trim();
  if (!clean) return null;
  const cleanLower = clean.toLowerCase();

  // 1. Check in-memory cache first (0ms, 0 reads)
  for (const cached of productMemoryCache.values()) {
    const b = (cached.barcode || '').trim().toLowerCase();
    const c = (cached.code || '').trim().toLowerCase();
    if (b === cleanLower || c === cleanLower || c === `#${cleanLower}` || `#${c}` === cleanLower) {
      return cached;
    }
  }

  // 2. Query Firestore directly (bounded limit(1) per field)
  try {
    const productsRef = getTenantCollection('products');
    const codeWithHash = clean.startsWith('#') ? clean : `#${clean}`;
    const codeWithoutHash = clean.startsWith('#') ? clean.slice(1) : clean;

    const queries = [
      getDocs(query(productsRef, where('barcode', '==', clean), limit(1))),
      getDocs(query(productsRef, where('code', '==', clean), limit(1))),
      getDocs(query(productsRef, where('code', '==', codeWithHash), limit(1))),
      getDocs(query(productsRef, where('code', '==', codeWithoutHash), limit(1))),
    ];

    const snaps = await Promise.all(queries);
    for (const snap of snaps) {
      if (!snap.empty) {
        const d = snap.docs[0];
        const prod = normalizeProduct({ id: d.id, ...d.data() });
        cacheProduct(prod);
        return prod;
      }
    }
  } catch (err) {
    logFirestoreError(err, OperationType.GET, getTenantPath('products'));
  }

  // 3. Fallback to small local cache if offline/demo
  const localMatch = getStoredProducts().find((p) => {
    const b = (p.barcode || '').trim().toLowerCase();
    const c = (p.code || '').trim().toLowerCase();
    return b === cleanLower || c === cleanLower || c === `#${cleanLower}` || `#${c}` === cleanLower;
  });

  return localMatch || null;
};

/**
 * Fetches exact total product count using Firestore aggregation (getCountFromServer)
 * without downloading product documents.
 */
export const fetchProductsCount = async (categoryId = 'all'): Promise<number> => {
  try {
    const productsRef = getTenantCollection('products');
    const q =
      categoryId && categoryId !== 'all'
        ? query(productsRef, where('categoryId', '==', categoryId))
        : productsRef;
    const snap = await getCountFromServer(q);
    const serverCount = snap.data().count;
    if (serverCount > 0) return serverCount;

    const local = getStoredProducts();
    if (local.length > 0) {
      return categoryId !== 'all' ? local.filter((p) => p.categoryId === categoryId).length : local.length;
    }
    return 0;
  } catch (err) {
    const local = getStoredProducts();
    return categoryId !== 'all' ? local.filter((p) => p.categoryId === categoryId).length : local.length;
  }
};

/**
 * Fetches server counts per category in parallel (with short TTL cache) for CategoryDropdown.
 */
export const fetchCategoryProductCounts = async (
  categoryIds: string[]
): Promise<Record<string, number>> => {
  const counts: Record<string, number> = {};
  const now = Date.now();
  const toFetch: string[] = [];

  for (const cid of categoryIds) {
    const cacheKey = `${currentTenantId}:${cid}`;
    const cached = categoryCountCache.get(cacheKey);
    if (cached && now - cached.ts < CATEGORY_COUNT_TTL_MS) {
      counts[cid] = cached.count;
    } else {
      toFetch.push(cid);
    }
  }

  if (toFetch.length === 0) return counts;

  try {
    const productsRef = getTenantCollection('products');
    await Promise.all(
      toFetch.map(async (cid) => {
        try {
          const snap = await getCountFromServer(query(productsRef, where('categoryId', '==', cid)));
          const val = snap.data().count;
          counts[cid] = val;
          categoryCountCache.set(`${currentTenantId}:${cid}`, { count: val, ts: now });
        } catch {
          counts[cid] = 0;
        }
      })
    );
  } catch {
    // fallback if offline
    const local = getStoredProducts();
    toFetch.forEach((cid) => {
      counts[cid] = local.filter((p) => p.categoryId === cid).length;
    });
  }

  return counts;
};

/**
 * Fetches critical / low-stock products count and bounded preview list ordered by stock ascending.
 */
export const fetchLowStockSummary = async (
  maxScan = 150
): Promise<{ items: Product[]; hasMore: boolean; outOfStockCount: number }> => {
  try {
    const productsRef = getTenantCollection('products');
    const [outSnap, lowestSnap] = await Promise.all([
      getCountFromServer(query(productsRef, where('stock', '<=', 0))).catch(() => null),
      getDocs(query(productsRef, orderBy('stock', 'asc'), orderBy(documentId(), 'asc'), limit(maxScan))),
    ]);

    if (lowestSnap.empty && getStoredProducts().length > 0) {
      const localCritical = getStoredProducts().filter((p) => p.stock <= p.minStock);
      return {
        items: localCritical.slice(0, maxScan),
        hasMore: localCritical.length > maxScan,
        outOfStockCount: localCritical.filter((p) => p.stock <= 0).length,
      };
    }

    const lowItems: Product[] = [];
    lowestSnap.docs.forEach((d, idx) => {
      const prod = cacheProduct(normalizeProduct({ id: d.id, ...d.data() }, idx));
      if (prod.stock <= prod.minStock) {
        lowItems.push(prod);
      }
    });

    const outOfStockCount = outSnap ? outSnap.data().count : lowItems.filter((p) => p.stock <= 0).length;
    return {
      items: lowItems,
      hasMore: lowestSnap.docs.length >= maxScan,
      outOfStockCount,
    };
  } catch (err) {
    const localCritical = getStoredProducts().filter((p) => p.stock <= p.minStock);
    return {
      items: localCritical.slice(0, maxScan),
      hasMore: false,
      outOfStockCount: localCritical.filter((p) => p.stock <= 0).length,
    };
  }
};

export interface DashboardStockMetrics {
  totalProducts: number;
  totalStockUnits: number;
  totalSaleValue: number | null;
  totalCostValue: number | null;
  isPartialEstimate: boolean;
}

/**
 * Fetches Dashboard stock summary using Firestore server-side aggregations (count + sum('stock')).
 * For catalogs <= 500 items, computes exact valuation; for huge catalogs (1,000–50,000+),
 * avoids downloading the full collection at boot and allows optional chunked valuation.
 */
export const fetchDashboardStockMetrics = async (): Promise<DashboardStockMetrics> => {
  try {
    const productsRef = getTenantCollection('products');
    const aggSnap = await getAggregateFromServer(productsRef, {
      totalProducts: count(),
      totalUnits: sum('stock'),
    });

    const totalProducts = aggSnap.data().totalProducts || 0;
    const totalStockUnits = aggSnap.data().totalUnits || 0;

    if (totalProducts === 0 && getStoredProducts().length > 0) {
      const local = getStoredProducts();
      return {
        totalProducts: local.length,
        totalStockUnits: local.reduce((s, p) => s + (p.stock || 0), 0),
        totalSaleValue: local.reduce((s, p) => s + (p.stock || 0) * (p.price || 0), 0),
        totalCostValue: local.reduce((s, p) => s + (p.stock || 0) * (p.costPrice || 0), 0),
        isPartialEstimate: false,
      };
    }

    if (totalProducts === 0) {
      return {
        totalProducts: 0,
        totalStockUnits: 0,
        totalSaleValue: 0,
        totalCostValue: 0,
        isPartialEstimate: false,
      };
    }

    // For catalogs <= 500 items, fetch once cleanly to compute exact monetary inventory value
    if (totalProducts <= 500) {
      const snap = await getDocs(query(productsRef, orderBy('name', 'asc'), limit(500)));
      let totalSaleValue = 0;
      let totalCostValue = 0;
      snap.docs.forEach((d, idx) => {
        const p = normalizeProduct({ id: d.id, ...d.data() }, idx);
        cacheProduct(p);
        totalSaleValue += (p.stock || 0) * (p.price || 0);
        totalCostValue += (p.stock || 0) * (p.costPrice || 0);
      });
      return {
        totalProducts,
        totalStockUnits,
        totalSaleValue,
        totalCostValue,
        isPartialEstimate: false,
      };
    }

    // Large catalog (> 500): return server-aggregated counts immediately with 0 document downloads!
    return {
      totalProducts,
      totalStockUnits,
      totalSaleValue: null,
      totalCostValue: null,
      isPartialEstimate: true,
    };
  } catch (err) {
    const local = getStoredProducts();
    return {
      totalProducts: local.length,
      totalStockUnits: local.reduce((s, p) => s + (p.stock || 0), 0),
      totalSaleValue: local.reduce((s, p) => s + (p.stock || 0) * (p.price || 0), 0),
      totalCostValue: local.reduce((s, p) => s + (p.stock || 0) * (p.costPrice || 0), 0),
      isPartialEstimate: false,
    };
  }
};

/**
 * Calculates full inventory valuation by paging safely in batches of 500 (on explicit user action).
 */
export const calculateFullInventoryValuation = async (
  onProgress?: (processed: number) => void
): Promise<{ totalSaleValue: number; totalCostValue: number; totalUnits: number; totalProducts: number }> => {
  const productsRef = getTenantCollection('products');
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
  let totalSaleValue = 0;
  let totalCostValue = 0;
  let totalUnits = 0;
  let totalProducts = 0;
  const BATCH = 500;

  while (true) {
    const q = query(
      productsRef,
      orderBy(documentId(), 'asc'),
      ...(cursor ? [startAfter(cursor)] : []),
      limit(BATCH)
    );
    const snap = await getDocs(q);
    if (snap.empty) break;

    snap.docs.forEach((d) => {
      const data = d.data();
      const stock = Number(data.stock) || 0;
      const price = Number(data.price) || 0;
      const costPrice = Number(data.costPrice) || 0;
      totalProducts += 1;
      totalUnits += stock;
      totalSaleValue += stock * price;
      totalCostValue += stock * costPrice;
    });

    onProgress?.(totalProducts);
    if (snap.docs.length < BATCH) break;
    cursor = snap.docs[snap.docs.length - 1];
  }

  return { totalSaleValue, totalCostValue, totalUnits, totalProducts };
};

/**
 * Fetches specific products by ID (batched in chunks of 30) e.g. for Dashboard sales metadata lookup.
 */
export const fetchProductsByIds = async (ids: string[]): Promise<Map<string, Product>> => {
  const result = new Map<string, Product>();
  const missingIds: string[] = [];

  for (const id of Array.from(new Set(ids)).filter(Boolean)) {
    const cached = productMemoryCache.get(id);
    if (cached) {
      result.set(id, cached);
    } else {
      missingIds.push(id);
    }
  }

  if (missingIds.length === 0) return result;

  try {
    const productsRef = getTenantCollection('products');
    for (let i = 0; i < missingIds.length; i += 30) {
      const chunk = missingIds.slice(i, i + 30);
      const snap = await getDocs(query(productsRef, where(documentId(), 'in', chunk)));
      snap.docs.forEach((d) => {
        const prod = normalizeProduct({ id: d.id, ...d.data() });
        cacheProduct(prod);
        result.set(prod.id, prod);
      });
    }
  } catch (err) {
    logFirestoreError(err, OperationType.GET, getTenantPath('products'));
  }

  return result;
};

/**
 * Paginated stream export of all products in batches of 500 for CSV generation without holding all in React state.
 */
export const exportAllProductsPaginated = async (
  onProgress?: (count: number) => void
): Promise<Product[]> => {
  const productsRef = getTenantCollection('products');
  const exported: Product[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
  const BATCH = 500;

  try {
    while (true) {
      const q = query(
        productsRef,
        orderBy('name', 'asc'),
        orderBy(documentId(), 'asc'),
        ...(cursor ? [startAfter(cursor)] : []),
        limit(BATCH)
      );
      const snap = await getDocs(q);
      if (snap.empty) break;

      snap.docs.forEach((d, idx) => {
        exported.push(normalizeProduct({ id: d.id, ...d.data() }, exported.length + idx));
      });

      onProgress?.(exported.length);
      if (snap.docs.length < BATCH) break;
      cursor = snap.docs[snap.docs.length - 1];
    }

    if (exported.length === 0 && getStoredProducts().length > 0) {
      return getStoredProducts();
    }
    return exported;
  } catch {
    return getStoredProducts();
  }
};

// ==================== LEGACY COMPATIBILITY SHIM (NO FULL-COLLECTION LISTENER) ====================
export const subscribeProducts = (callback: (products: Product[]) => void) => {
  let active = true;
  fetchProductsPage({ pageSize: 50 }).then((res) => {
    if (active) callback(res.items);
  });

  const unsubMutations = subscribeProductMutations(() => {
    // Only refresh bounded first page if legacy caller uses this shim
    fetchProductsPage({ pageSize: 50 }).then((res) => {
      if (active) callback(res.items);
    });
  });

  return () => {
    active = false;
    unsubMutations();
  };
};

// ==================== PRODUCT MUTATIONS (TARGETED, NO FULL RELOAD) ====================
export const isStoragePathReferencedElsewhere = async (
  storagePath: string,
  excludeProductId?: string
): Promise<boolean> => {
  const cleanPath = (storagePath || '').trim();
  if (!cleanPath) return false;
  try {
    const productsRef = getTenantCollection('products');
    const [byMain, byThumb] = await Promise.all([
      getDocs(query(productsRef, where('imageStoragePath', '==', cleanPath), limit(2))),
      getDocs(query(productsRef, where('thumbnailStoragePath', '==', cleanPath), limit(2))),
    ]);

    const hasMainRef = byMain.docs.some((d) => d.id !== excludeProductId);
    const hasThumbRef = byThumb.docs.some((d) => d.id !== excludeProductId);
    return hasMainRef || hasThumbRef;
  } catch {
    // Em dúvida (ex: falha de rede), assume referenciado para evitar exclusão indevida
    return true;
  }
};

export const generateNewProductId = (): string =>
  `prod-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;

export const createProduct = async (
  productData: Omit<Product, 'id'> & { id?: string }
): Promise<string> => {
  const newId = (productData.id || '').trim() || generateNewProductId();
  const now = new Date().toISOString();
  const cleanData: Product = normalizeProduct(
    cleanFirestoreData({
      ...productData,
      id: newId,
      createdAt: now,
      updatedAt: now,
    })
  );

  // 1. Update in-memory cache & bounded local fallback
  cacheProduct(cleanData);
  const currentLocal = getStoredProducts();
  if (currentLocal.length < MAX_LOCAL_STORAGE_PRODUCTS) {
    setStoredData(getScopedKey(STORAGE_KEYS.PRODUCTS), [cleanData, ...currentLocal.filter((p) => p.id !== newId)]);
  }

  // 2. Notify UI to insert ONLY this record without re-querying Firestore
  emitProductMutation({ type: 'created', product: cleanData });

  // 3. Persist single doc to Firestore (non-blocking if offline)
  const syncToCloud = async () => {
    try {
      const docRef = getTenantDoc('products', newId);
      await setDoc(docRef, cleanFirestoreData(cleanData), { merge: true });
    } catch (err) {
      logFirestoreError(err, OperationType.CREATE, getTenantPath(`products/${newId}`));
    }
  };
  const timeoutMs = typeof navigator !== 'undefined' && navigator.onLine === false ? 150 : 1500;
  await Promise.race([syncToCloud(), new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);

  return newId;
};

export const updateProduct = async (id: string, productData: Partial<Product>): Promise<void> => {
  const existing = productMemoryCache.get(id) || getStoredProducts().find((p) => p.id === id);
  const now = new Date().toISOString();
  const updatedItem: Product = normalizeProduct({
    ...(existing || ({} as Product)),
    ...productData,
    id,
    updatedAt: now,
  });

  // 1. Update in-memory cache & bounded local fallback
  cacheProduct(updatedItem);
  const currentLocal = getStoredProducts();
  if (currentLocal.some((p) => p.id === id)) {
    setStoredData(
      getScopedKey(STORAGE_KEYS.PRODUCTS),
      currentLocal.map((p) => (p.id === id ? updatedItem : p))
    );
  }

  // 2. Notify UI to update ONLY this record
  emitProductMutation({ type: 'updated', product: updatedItem });

  // 3. Persist targeted fields to Firestore (non-blocking if offline)
  const syncToCloud = async () => {
    try {
      const docRef = getTenantDoc('products', id);
      await setDoc(docRef, cleanFirestoreData({ ...productData, id, updatedAt: now }), { merge: true });
    } catch (err) {
      logFirestoreError(err, OperationType.UPDATE, getTenantPath(`products/${id}`));
    }
  };
  const timeoutMs = typeof navigator !== 'undefined' && navigator.onLine === false ? 150 : 1500;
  await Promise.race([syncToCloud(), new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
};

export const deleteProduct = async (id: string): Promise<void> => {
  const existing =
    productMemoryCache.get(id) || getStoredProducts().find((p) => p.id === id) || null;
  let candidateStoragePaths: Array<string | undefined> = existing
    ? [existing.imageStoragePath, existing.thumbnailStoragePath]
    : [];

  // 1. Remove from memory cache & bounded local fallback
  productMemoryCache.delete(id);
  const currentLocal = getStoredProducts();
  if (currentLocal.some((p) => p.id === id)) {
    setStoredData(
      getScopedKey(STORAGE_KEYS.PRODUCTS),
      currentLocal.filter((p) => p.id !== id)
    );
  }

  // 2. Notify UI to remove ONLY this item without reloading collection
  emitProductMutation({ type: 'deleted', productId: id });

  // 3. Delete single document in Firestore and, after confirmation, clean up unreferenced Storage files
  const syncToCloud = async () => {
    try {
      const docRef = getTenantDoc('products', id);
      if (candidateStoragePaths.length === 0) {
        try {
          const snap = await getDoc(docRef);
          if (snap.exists()) {
            const data = snap.data();
            candidateStoragePaths = [data.imageStoragePath, data.thumbnailStoragePath];
          }
        } catch {
          // ignore pre-read failure
        }
      }

      await deleteDoc(docRef);

      const tenantId = getTenantId();
      if (tenantId && candidateStoragePaths.some(Boolean)) {
        await deleteStorageFilesIfUnused(tenantId, candidateStoragePaths, (path) =>
          isStoragePathReferencedElsewhere(path, id)
        );
      }
    } catch (err) {
      logFirestoreError(err, OperationType.DELETE, getTenantPath(`products/${id}`));
    }
  };
  const timeoutMs = typeof navigator !== 'undefined' && navigator.onLine === false ? 150 : 1500;
  await Promise.race([syncToCloud(), new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
};

export const adjustProductStock = async (id: string, delta: number): Promise<void> => {
  const now = new Date().toISOString();
  const existing = productMemoryCache.get(id) || getStoredProducts().find((p) => p.id === id);
  const optimisticNewStock = existing ? Math.max(0, (existing.stock || 0) + delta) : undefined;

  if (existing && optimisticNewStock !== undefined) {
    cacheProduct({ ...existing, stock: optimisticNewStock, updatedAt: now });
  }

  const currentLocal = getStoredProducts();
  if (currentLocal.some((p) => p.id === id)) {
    setStoredData(
      getScopedKey(STORAGE_KEYS.PRODUCTS),
      currentLocal.map((p) =>
        p.id === id ? { ...p, stock: Math.max(0, (p.stock || 0) + delta), updatedAt: now } : p
      )
    );
  }

  // Notify UI immediately for the single affected product
  emitProductMutation({
    type: 'stock_adjusted',
    productId: id,
    delta,
    newStock: optimisticNewStock,
    updatedAt: now,
  });

  // Atomic Firestore single-document update/transaction (non-blocking if offline)
  const syncToCloud = async () => {
    try {
      const docRef = getTenantDoc('products', id);
      if (delta >= 0) {
        await updateDoc(docRef, {
          stock: increment(delta),
          updatedAt: now,
        });
      } else {
        const confirmedStock = await runTransaction(db, async (tx) => {
          const snap = await tx.get(docRef);
          if (!snap.exists()) return null;
          const cur = Number(snap.data().stock) || 0;
          const next = Math.max(0, cur + delta);
          tx.update(docRef, { stock: next, updatedAt: now });
          return next;
        });
        if (confirmedStock !== null && existing) {
          cacheProduct({ ...existing, stock: confirmedStock, updatedAt: now });
          emitProductMutation({
            type: 'stock_adjusted',
            productId: id,
            delta: 0,
            newStock: confirmedStock,
            updatedAt: now,
          });
        }
      }
    } catch (err) {
      logFirestoreError(err, OperationType.UPDATE, getTenantPath(`products/${id}`));
    }
  };
  const timeoutMs = typeof navigator !== 'undefined' && navigator.onLine === false ? 150 : 1500;
  await Promise.race([syncToCloud(), new Promise<void>((resolve) => setTimeout(resolve, timeoutMs))]);
};

// ==================== CATEGORIES ====================
export const subscribeCategories = (callback: (categories: Category[]) => void) => {
  callback(getStoredCategories());

  const categoriesRef = getTenantCollection('categories');
  const q = query(categoriesRef, orderBy('name', 'asc'), limit(200));

  const unsubFirestore = onSnapshot(
    q,
    (snapshot) => {
      if (!snapshot.empty) {
        const list: Category[] = [];
        snapshot.forEach((docSnap) => {
          list.push({ id: docSnap.id, ...docSnap.data() } as Category);
        });
        setStoredData(getScopedKey(STORAGE_KEYS.CATEGORIES), list);
        callback(list);
      } else {
        setStoredData(getScopedKey(STORAGE_KEYS.CATEGORIES), []);
        callback([]);
      }
    },
    (error) => {
      logFirestoreError(error, OperationType.LIST, getTenantPath('categories'));
      callback(getStoredCategories());
    }
  );

  const localHandler = (e: any) => {
    if (e.detail?.key === getScopedKey(STORAGE_KEYS.CATEGORIES)) {
      callback(e.detail.data);
    }
  };
  window.addEventListener('pdv_local_sync_event', localHandler);

  return () => {
    unsubFirestore();
    window.removeEventListener('pdv_local_sync_event', localHandler);
  };
};

export const createCategory = async (categoryData: Omit<Category, 'id'>): Promise<string> => {
  const newId = `cat-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
  const cleanData = cleanFirestoreData({
    id: newId,
    ...categoryData,
    createdAt: new Date().toISOString(),
  });

  const current = getStoredCategories();
  setStoredData(getScopedKey(STORAGE_KEYS.CATEGORIES), [...current, cleanData]);

  try {
    const docRef = getTenantDoc('categories', newId);
    await setDoc(docRef, cleanData, { merge: true });
  } catch (err) {
    logFirestoreError(err, OperationType.CREATE, getTenantPath(`categories/${newId}`));
  }

  return newId;
};

export const updateCategory = async (id: string, categoryData: Partial<Category>): Promise<void> => {
  const current = getStoredCategories();
  const updated = current.map((c) => (c.id === id ? { ...c, ...categoryData, id } : c));
  setStoredData(getScopedKey(STORAGE_KEYS.CATEGORIES), updated);

  try {
    const docRef = getTenantDoc('categories', id);
    await setDoc(docRef, cleanFirestoreData(categoryData), { merge: true });
  } catch (err) {
    logFirestoreError(err, OperationType.UPDATE, getTenantPath(`categories/${id}`));
  }
};

export const deleteCategory = async (id: string): Promise<void> => {
  const current = getStoredCategories();
  setStoredData(getScopedKey(STORAGE_KEYS.CATEGORIES), current.filter((c) => c.id !== id));

  try {
    const docRef = getTenantDoc('categories', id);
    await deleteDoc(docRef);
  } catch (err) {
    logFirestoreError(err, OperationType.DELETE, getTenantPath(`categories/${id}`));
  }
};

// ==================== CUSTOMERS ====================
export const subscribeCustomers = (callback: (customers: Customer[]) => void) => {
  callback(getStoredCustomers());

  const customersRef = getTenantCollection('customers');
  const q = query(customersRef, orderBy('name', 'asc'), limit(500));

  const unsubFirestore = onSnapshot(
    q,
    (snapshot) => {
      if (!snapshot.empty) {
        const list: Customer[] = [];
        snapshot.forEach((docSnap) => {
          list.push({ id: docSnap.id, ...docSnap.data() } as Customer);
        });
        setStoredData(getScopedKey(STORAGE_KEYS.CUSTOMERS), list);
        callback(list);
      } else {
        const local = getStoredCustomers();
        callback(local);
      }
    },
    (error) => {
      logFirestoreError(error, OperationType.LIST, getTenantPath('customers'));
      callback(getStoredCustomers());
    }
  );

  const localHandler = (e: any) => {
    if (e.detail?.key === getScopedKey(STORAGE_KEYS.CUSTOMERS)) {
      callback(e.detail.data);
    }
  };
  window.addEventListener('pdv_local_sync_event', localHandler);

  return () => {
    unsubFirestore();
    window.removeEventListener('pdv_local_sync_event', localHandler);
  };
};

export const createCustomer = async (customerData: Omit<Customer, 'id'>): Promise<string> => {
  const newId = `cust-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
  const cleanData = cleanFirestoreData({
    id: newId,
    ...customerData,
    createdAt: new Date().toISOString(),
  });

  const current = getStoredCustomers();
  setStoredData(getScopedKey(STORAGE_KEYS.CUSTOMERS), [cleanData, ...current]);

  try {
    const docRef = getTenantDoc('customers', newId);
    await setDoc(docRef, cleanData, { merge: true });
  } catch (err) {
    logFirestoreError(err, OperationType.CREATE, getTenantPath(`customers/${newId}`));
  }

  return newId;
};

export const updateCustomer = async (id: string, customerData: Partial<Customer>): Promise<void> => {
  const current = getStoredCustomers();
  const updated = current.map((c) => (c.id === id ? { ...c, ...customerData, id } : c));
  setStoredData(getScopedKey(STORAGE_KEYS.CUSTOMERS), updated);

  try {
    const docRef = getTenantDoc('customers', id);
    await setDoc(docRef, cleanFirestoreData(customerData), { merge: true });
  } catch (err) {
    logFirestoreError(err, OperationType.UPDATE, getTenantPath(`customers/${id}`));
  }
};

export const deleteCustomer = async (id: string): Promise<void> => {
  const current = getStoredCustomers();
  setStoredData(getScopedKey(STORAGE_KEYS.CUSTOMERS), current.filter((c) => c.id !== id));

  try {
    const docRef = getTenantDoc('customers', id);
    await deleteDoc(docRef);
  } catch (err) {
    logFirestoreError(err, OperationType.DELETE, getTenantPath(`customers/${id}`));
  }
};

// ==================== SALES ====================
export const subscribeSales = (callback: (sales: Sale[]) => void) => {
  callback(getStoredSales());

  const salesRef = getTenantCollection('sales');
  const q = query(salesRef, orderBy('createdAt', 'desc'), limit(500));

  const unsubFirestore = onSnapshot(
    q,
    (snapshot) => {
      if (!snapshot.empty) {
        const list: Sale[] = [];
        snapshot.forEach((docSnap) => {
          list.push({ id: docSnap.id, ...docSnap.data() } as Sale);
        });
        setStoredData(getScopedKey(STORAGE_KEYS.SALES), list);
        callback(list);
      } else {
        setStoredData(getScopedKey(STORAGE_KEYS.SALES), []);
        callback([]);
      }
    },
    (error) => {
      logFirestoreError(error, OperationType.LIST, getTenantPath('sales'));
      callback(getStoredSales());
    }
  );

  const localHandler = (e: any) => {
    if (e.detail?.key === getScopedKey(STORAGE_KEYS.SALES)) {
      callback(e.detail.data);
    }
  };
  window.addEventListener('pdv_local_sync_event', localHandler);

  return () => {
    unsubFirestore();
    window.removeEventListener('pdv_local_sync_event', localHandler);
  };
};

export const subscribeQuotes = (callback: (quotes: Quote[]) => void) => {
  callback(getStoredQuotes());

  const colRef = getTenantCollection('quotes');
  const q = query(colRef, orderBy('createdAt', 'desc'), limit(200));

  const unsubFirestore = onSnapshot(
    q,
    (snapshot) => {
      try {
        if (!snapshot.empty) {
          const list: Quote[] = [];
          snapshot.forEach((docSnap) => {
            list.push({ id: docSnap.id, ...docSnap.data() } as Quote);
          });

          const local = getStoredQuotes();
          const mergedMap = new Map<string, Quote>();
          local.forEach((item) => mergedMap.set(item.id, item));
          list.forEach((item) => mergedMap.set(item.id, item));

          const merged = Array.from(mergedMap.values()).sort(
            (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
          );

          setStoredData(getScopedKey(STORAGE_KEYS.QUOTES), merged);
          callback(merged);
        } else {
          setStoredData(getScopedKey(STORAGE_KEYS.QUOTES), []);
          callback([]);
        }
      } catch (err) {
        console.warn('Erro ao processar snapshot de orçamentos:', err);
      }
    },
    (error) => {
      logFirestoreError(error, OperationType.LIST, getTenantPath('quotes'));
      callback(getStoredQuotes());
    }
  );

  const localHandler = (e: any) => {
    if (e.detail?.key === getScopedKey(STORAGE_KEYS.QUOTES)) {
      callback(e.detail.data);
    }
  };
  window.addEventListener('pdv_local_sync_event', localHandler);

  return () => {
    unsubFirestore();
    window.removeEventListener('pdv_local_sync_event', localHandler);
  };
};

export const saveQuoteTransaction = async (
  quoteData: Omit<Quote, 'id' | 'quoteNumber' | 'createdAt'>
): Promise<Quote> => {
  const quoteId = `quote-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
  const quoteNumber = `ORC-${Date.now().toString().slice(-6)}`;
  const createdAt = new Date().toISOString();

  const fullQuote: Quote = cleanFirestoreData({
    id: quoteId,
    quoteNumber,
    ...quoteData,
    createdAt,
  });

  const currentQuotes = getStoredQuotes();
  setStoredData(getScopedKey(STORAGE_KEYS.QUOTES), [fullQuote, ...currentQuotes]);

  const syncToCloud = async () => {
    try {
      const qRef = getTenantDoc('quotes', quoteId);
      await setDoc(qRef, fullQuote, { merge: true });
    } catch (err) {
      logFirestoreError(err, OperationType.CREATE, getTenantPath(`quotes/${quoteId}`));
    }
  };

  await Promise.race([syncToCloud(), new Promise((resolve) => setTimeout(resolve, 500))]);

  return fullQuote;
};

export const updateQuoteStatus = async (
  quoteId: string,
  status: QuoteStatus,
  convertedSaleId?: string
): Promise<void> => {
  const currentQuotes = getStoredQuotes();
  const updatedAt = new Date().toISOString();
  const updatedQuotes = currentQuotes.map((q) => {
    if (q.id === quoteId) {
      return {
        ...q,
        status,
        convertedSaleId: convertedSaleId || q.convertedSaleId,
        convertedAt: status === 'converted' ? updatedAt : q.convertedAt,
        updatedAt,
      };
    }
    return q;
  });

  setStoredData(getScopedKey(STORAGE_KEYS.QUOTES), updatedQuotes);

  try {
    const qRef = getTenantDoc('quotes', quoteId);
    const updateData: any = { status, updatedAt };
    if (convertedSaleId) updateData.convertedSaleId = convertedSaleId;
    if (status === 'converted') updateData.convertedAt = updatedAt;
    await updateDoc(qRef, updateData);
  } catch (err) {
    logFirestoreError(err, OperationType.UPDATE, getTenantPath(`quotes/${quoteId}`));
  }
};

export const deleteQuote = async (quoteId: string): Promise<void> => {
  const currentQuotes = getStoredQuotes();
  setStoredData(
    getScopedKey(STORAGE_KEYS.QUOTES),
    currentQuotes.filter((q) => q.id !== quoteId)
  );

  try {
    const qRef = getTenantDoc('quotes', quoteId);
    await deleteDoc(qRef);
  } catch (err) {
    logFirestoreError(err, OperationType.DELETE, getTenantPath(`quotes/${quoteId}`));
  }
};

export const processSaleTransaction = async (
  saleData: Omit<Sale, 'id' | 'saleNumber' | 'createdAt'>
): Promise<Sale> => {
  const saleId = `sale-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
  const saleNumber = `VD-${Date.now().toString().slice(-6)}`;
  const createdAt = new Date().toISOString();

  const fullSale: Sale = cleanFirestoreData({
    id: saleId,
    saleNumber,
    ...saleData,
    createdAt,
  });

  // 1. Add to local sales immediately
  const currentSales = getStoredSales();
  setStoredData(getScopedKey(STORAGE_KEYS.SALES), [fullSale, ...currentSales]);

  // 2. Targeted stock decrement in memory cache, bounded local cache, & UI mutation bus (NO full catalog scan)
  const itemDeltaMap = new Map<string, number>();
  saleData.items.forEach((i) => {
    if (i.productId) {
      itemDeltaMap.set(i.productId, (itemDeltaMap.get(i.productId) || 0) + i.quantity);
    }
  });

  itemDeltaMap.forEach((qty, productId) => {
    const cached = productMemoryCache.get(productId);
    const newStock = cached ? Math.max(0, (cached.stock || 0) - qty) : undefined;
    if (cached && newStock !== undefined) {
      cacheProduct({ ...cached, stock: newStock, updatedAt: createdAt });
    }
    emitProductMutation({
      type: 'stock_adjusted',
      productId,
      delta: -qty,
      newStock,
      updatedAt: createdAt,
    });
  });

  const localProducts = getStoredProducts();
  if (localProducts.length > 0 && localProducts.some((p) => itemDeltaMap.has(p.id))) {
    setStoredData(
      getScopedKey(STORAGE_KEYS.PRODUCTS),
      localProducts.map((p) => {
        const qty = itemDeltaMap.get(p.id);
        return qty ? { ...p, stock: Math.max(0, (p.stock || 0) - qty), updatedAt: createdAt } : p;
      })
    );
  }

  // 3. Sync to Firestore in background/fast race (never block POS transaction)
  const syncToCloud = async () => {
    try {
      const saleRef = getTenantDoc('sales', saleId);
      await setDoc(saleRef, fullSale, { merge: true });

      const batch = writeBatch(db);
      itemDeltaMap.forEach((qty, productId) => {
        const pRef = getTenantDoc('products', productId);
        batch.update(pRef, {
          stock: increment(-qty),
          updatedAt: createdAt,
        });
      });
      await batch.commit();
    } catch (err) {
      logFirestoreError(err, OperationType.WRITE, getTenantPath(`sales/${saleId}`));
    }
  };

  await Promise.race([syncToCloud(), new Promise((resolve) => setTimeout(resolve, 500))]);

  return fullSale;
};

export const cancelSale = async (sale: Sale, canceledBy: string, reason?: string): Promise<void> => {
  if (sale.status === 'canceled') return;

  const updatedAt = new Date().toISOString();

  // 1. Update local sale status
  const currentSales = getStoredSales();
  const updatedSales = currentSales.map((s) => {
    if (s.id === sale.id) {
      return {
        ...s,
        status: 'canceled' as const,
        canceledAt: updatedAt,
        canceledBy,
        cancelReason: reason || 'Cancelamento solicitado pelo operador',
      };
    }
    return s;
  });
  setStoredData(getScopedKey(STORAGE_KEYS.SALES), updatedSales);

  // 2. Restore stock via targeted updates
  const itemRestoreMap = new Map<string, number>();
  sale.items.forEach((i) => {
    if (i.productId) {
      itemRestoreMap.set(i.productId, (itemRestoreMap.get(i.productId) || 0) + i.quantity);
    }
  });

  itemRestoreMap.forEach((qty, productId) => {
    const cached = productMemoryCache.get(productId);
    const newStock = cached ? (cached.stock || 0) + qty : undefined;
    if (cached && newStock !== undefined) {
      cacheProduct({ ...cached, stock: newStock, updatedAt });
    }
    emitProductMutation({
      type: 'stock_adjusted',
      productId,
      delta: qty,
      newStock,
      updatedAt,
    });
  });

  const localProducts = getStoredProducts();
  if (localProducts.length > 0 && localProducts.some((p) => itemRestoreMap.has(p.id))) {
    setStoredData(
      getScopedKey(STORAGE_KEYS.PRODUCTS),
      localProducts.map((p) => {
        const qty = itemRestoreMap.get(p.id);
        return qty ? { ...p, stock: (p.stock || 0) + qty, updatedAt } : p;
      })
    );
  }

  // 3. Firestore batch update
  const syncCancelToCloud = async () => {
    try {
      const batch = writeBatch(db);
      const saleRef = getTenantDoc('sales', sale.id);
      batch.set(
        saleRef,
        {
          status: 'canceled',
          canceledAt: updatedAt,
          canceledBy,
          cancelReason: reason || 'Cancelamento solicitado pelo operador',
        },
        { merge: true }
      );

      itemRestoreMap.forEach((qty, productId) => {
        const pRef = getTenantDoc('products', productId);
        batch.update(pRef, {
          stock: increment(qty),
          updatedAt,
        });
      });

      await batch.commit();
    } catch (err) {
      logFirestoreError(err, OperationType.UPDATE, getTenantPath(`sales/${sale.id}`));
    }
  };

  await Promise.race([syncCancelToCloud(), new Promise((resolve) => setTimeout(resolve, 500))]);
};

export const processReturnTransaction = async (returnData: {
  operatorId: string;
  operatorName: string;
  customerId?: string;
  customerName?: string;
  items: CartItem[];
  subtotal: number;
  total: number;
  paymentMethod: PaymentMethod;
  returnReason?: string;
  notes?: string;
}): Promise<Sale> => {
  const saleId = `return-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`;
  const saleNumber = `DEV-${Date.now().toString().slice(-6)}`;
  const createdAt = new Date().toISOString();

  const fullReturn: Sale = cleanFirestoreData({
    id: saleId,
    saleNumber,
    operatorId: returnData.operatorId,
    operatorName: returnData.operatorName,
    customerId: returnData.customerId,
    customerName: returnData.customerName || 'Consumidor Final (Balcão)',
    items: returnData.items.map((i) => ({
      productId: i.product.id,
      productName: i.product.name,
      productCode: i.product.code,
      quantity: i.quantity,
      unit: i.product.unit || 'UN',
      unitPrice: i.unitPrice,
      costPrice: i.product.costPrice || 0,
      discount: i.discount || 0,
      total: i.total,
    })),
    subtotal: returnData.subtotal,
    discount: 0,
    total: returnData.total,
    totalCost: returnData.items.reduce((sum, i) => sum + (i.product.costPrice || 0) * i.quantity, 0),
    paymentMethod: returnData.paymentMethod,
    amountPaid: returnData.total,
    change: 0,
    notes:
      returnData.notes ||
      (returnData.returnReason ? `Motivo: ${returnData.returnReason}` : 'Devolução de produtos ao estoque'),
    status: 'returned' as const,
    returnReason: returnData.returnReason || 'Devolução solicitada pelo cliente',
    returnedAt: createdAt,
    returnedBy: returnData.operatorName,
    createdAt,
  });

  // 1. Add to local sales immediately
  const currentSales = getStoredSales();
  setStoredData(getScopedKey(STORAGE_KEYS.SALES), [fullReturn, ...currentSales]);

  // 2. Targeted stock increment in memory cache & UI mutation bus
  const returnQtyMap = new Map<string, number>();
  returnData.items.forEach((i) => {
    if (i.product.id) {
      returnQtyMap.set(i.product.id, (returnQtyMap.get(i.product.id) || 0) + i.quantity);
    }
  });

  returnQtyMap.forEach((qty, productId) => {
    const cached = productMemoryCache.get(productId);
    const newStock = cached ? (cached.stock || 0) + qty : undefined;
    if (cached && newStock !== undefined) {
      cacheProduct({ ...cached, stock: newStock, updatedAt: createdAt });
    }
    emitProductMutation({
      type: 'stock_adjusted',
      productId,
      delta: qty,
      newStock,
      updatedAt: createdAt,
    });
  });

  const localProducts = getStoredProducts();
  if (localProducts.length > 0 && localProducts.some((p) => returnQtyMap.has(p.id))) {
    setStoredData(
      getScopedKey(STORAGE_KEYS.PRODUCTS),
      localProducts.map((p) => {
        const qty = returnQtyMap.get(p.id);
        return qty ? { ...p, stock: (p.stock || 0) + qty, updatedAt: createdAt } : p;
      })
    );
  }

  // 3. Sync to Firestore in background / fast race
  const syncReturnToCloud = async () => {
    try {
      const batch = writeBatch(db);
      const saleRef = getTenantDoc('sales', saleId);
      batch.set(saleRef, fullReturn, { merge: true });

      returnQtyMap.forEach((qty, productId) => {
        const pRef = getTenantDoc('products', productId);
        batch.update(pRef, {
          stock: increment(qty),
          updatedAt: createdAt,
        });
      });

      await batch.commit();
    } catch (err) {
      logFirestoreError(err, OperationType.WRITE, getTenantPath(`sales/${saleId}`));
    }
  };

  await Promise.race([syncReturnToCloud(), new Promise((resolve) => setTimeout(resolve, 500))]);

  return fullReturn;
};

// ==================== USERS ====================
export const subscribeUsers = (callback: (users: UserProfile[]) => void) => {
  callback(getStoredUsers());

  const usersRef = getTenantCollection('users');
  const q = query(usersRef, orderBy('name', 'asc'), limit(100));

  const unsubFirestore = onSnapshot(
    q,
    (snapshot) => {
      if (!snapshot.empty) {
        const list: UserProfile[] = [];
        snapshot.forEach((docSnap) => {
          list.push({ id: docSnap.id, ...docSnap.data() } as UserProfile);
        });
        setStoredData(getScopedKey(STORAGE_KEYS.USERS), list);
        callback(list);
      } else {
        const local = getStoredUsers();
        callback(local);
      }
    },
    (error) => {
      logFirestoreError(error, OperationType.LIST, getTenantPath('users'));
      callback(getStoredUsers());
    }
  );

  const localHandler = (e: any) => {
    if (e.detail?.key === getScopedKey(STORAGE_KEYS.USERS)) {
      callback(e.detail.data);
    }
  };
  window.addEventListener('pdv_local_sync_event', localHandler);

  return () => {
    unsubFirestore();
    window.removeEventListener('pdv_local_sync_event', localHandler);
  };
};

export const saveUserProfile = async (user: UserProfile): Promise<void> => {
  const current = getStoredUsers();
  const exists = current.some((u) => u.id === user.id);
  const updated = exists ? current.map((u) => (u.id === user.id ? user : u)) : [...current, user];
  setStoredData(getScopedKey(STORAGE_KEYS.USERS), updated);

  try {
    const userRef = getTenantDoc('users', user.id);
    await setDoc(userRef, cleanFirestoreData(user), { merge: true });
  } catch (err) {
    logFirestoreError(err, OperationType.WRITE, getTenantPath(`users/${user.id}`));
  }
};

export const updateUserProfile = async (id: string, updates: Partial<UserProfile>): Promise<void> => {
  const current = getStoredUsers();
  const updated = current.map((u) => (u.id === id ? { ...u, ...updates, id } : u));
  setStoredData(getScopedKey(STORAGE_KEYS.USERS), updated);

  try {
    const userRef = getTenantDoc('users', id);
    await setDoc(userRef, cleanFirestoreData(updates), { merge: true });
  } catch (err) {
    logFirestoreError(err, OperationType.UPDATE, getTenantPath(`users/${id}`));
  }
};

export const deleteUserProfile = async (id: string): Promise<void> => {
  const current = getStoredUsers();
  setStoredData(getScopedKey(STORAGE_KEYS.USERS), current.filter((u) => u.id !== id));

  try {
    const userRef = getTenantDoc('users', id);
    await deleteDoc(userRef);
  } catch (err) {
    logFirestoreError(err, OperationType.DELETE, getTenantPath(`users/${id}`));
  }
};

// ==================== STORE SETTINGS ====================
export const subscribeStoreSettings = (callback: (settings: StoreSettings) => void) => {
  callback(getStoredSettings());

  const settingsRef = getTenantDoc('settings', 'store');
  const unsubFirestore = onSnapshot(
    settingsRef,
    (snap) => {
      if (snap.exists()) {
        const merged = { ...DEFAULT_STORE_SETTINGS, ...(snap.data() as StoreSettings) };
        setStoredData(getScopedKey(STORAGE_KEYS.SETTINGS), merged);
        callback(merged);
      } else {
        const local = getStoredSettings();
        callback(local);
      }
    },
    (error) => {
      logFirestoreError(error, OperationType.GET, getTenantPath('settings/store'));
      callback(getStoredSettings());
    }
  );

  const localHandler = (e: any) => {
    if (e.detail?.key === getScopedKey(STORAGE_KEYS.SETTINGS)) {
      callback(e.detail.data);
    }
  };
  window.addEventListener('pdv_local_sync_event', localHandler);

  return () => {
    unsubFirestore();
    window.removeEventListener('pdv_local_sync_event', localHandler);
  };
};

export const getStoreSettings = async (): Promise<StoreSettings> => {
  return getStoredSettings();
};

export const saveStoreSettings = async (settings: StoreSettings): Promise<void> => {
  const merged = { ...getStoredSettings(), ...settings };
  setStoredData(getScopedKey(STORAGE_KEYS.SETTINGS), merged);

  try {
    const settingsRef = getTenantDoc('settings', 'store');
    await setDoc(settingsRef, cleanFirestoreData(settings), { merge: true });
  } catch (err) {
    logFirestoreError(err, OperationType.WRITE, getTenantPath('settings/store'));
  }
};

// ==================== CLEAR ALL DATABASE DATA ====================
export const clearAllDatabaseData = async (options?: {
  includeProducts?: boolean;
  includeSales?: boolean;
  includeCustomers?: boolean;
  includeCategories?: boolean;
}): Promise<{ deletedCounts: { products: number; sales: number; customers: number; categories: number } }> => {
  const {
    includeProducts = true,
    includeSales = true,
    includeCustomers = true,
    includeCategories = true,
  } = options || {};

  const deletedCounts = { products: 0, sales: 0, customers: 0, categories: 0 };

  if (includeProducts) {
    deletedCounts.products = await fetchProductsCount('all');
    productMemoryCache.clear();
    setStoredData(getScopedKey(STORAGE_KEYS.PRODUCTS), []);
    emitProductMutation({ type: 'cleared' });
  }
  if (includeSales) {
    deletedCounts.sales = getStoredSales().length;
    setStoredData(getScopedKey(STORAGE_KEYS.SALES), []);
    setStoredData(getScopedKey(STORAGE_KEYS.QUOTES), []);
  }
  if (includeCustomers) {
    deletedCounts.customers = getStoredCustomers().length;
    setStoredData(getScopedKey(STORAGE_KEYS.CUSTOMERS), []);
  }
  if (includeCategories) {
    deletedCounts.categories = getStoredCategories().length;
    setStoredData(getScopedKey(STORAGE_KEYS.CATEGORIES), []);
  }

  // Clear Firestore collections safely in chunked batches of 400 (respecting 500-op Firestore batch limit)
  const clearCollection = async (name: string) => {
    try {
      const colRef = getTenantCollection(name);
      while (true) {
        const snap = await getDocs(query(colRef, limit(400)));
        if (snap.empty) break;
        const batch = writeBatch(db);
        snap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
        if (snap.docs.length < 400) break;
      }
    } catch (e) {
      logFirestoreError(e, OperationType.DELETE, getTenantPath(name));
    }
  };

  if (includeProducts) {
    await clearCollection('products');
    await clearCollection(PRODUCT_IMAGES_COLLECTION);
    await clearAllCachedProductImages();
  }
  if (includeSales) {
    await clearCollection('sales');
    await clearCollection('quotes');
  }
  if (includeCustomers) await clearCollection('customers');
  if (includeCategories) await clearCollection('categories');

  try {
    localStorage.removeItem('pdv_cart_items');
    localStorage.removeItem('pdv_current_discount');
    localStorage.removeItem('pdv_applied_customer_id');
  } catch (e) {}

  return { deletedCounts };
};

// ==================== SEED INITIAL DEMO DATA ====================
export const seedInitialDemoData = async (): Promise<{
  productsCount: number;
  categoriesCount: number;
  customersCount: number;
}> => {
  setStoredData(getScopedKey(STORAGE_KEYS.CATEGORIES), DEFAULT_CATEGORIES);
  setStoredData(getScopedKey(STORAGE_KEYS.PRODUCTS), DEFAULT_PRODUCTS);
  setStoredData(getScopedKey(STORAGE_KEYS.CUSTOMERS), DEFAULT_CUSTOMERS);
  setStoredData(getScopedKey(STORAGE_KEYS.USERS), DEFAULT_USERS);
  setStoredData(getScopedKey(STORAGE_KEYS.SALES), DEFAULT_SALES);
  setStoredData(getScopedKey(STORAGE_KEYS.SETTINGS), DEFAULT_STORE_SETTINGS);

  try {
    const batch = writeBatch(db);

    for (const cat of DEFAULT_CATEGORIES) {
      batch.set(getTenantDoc('categories', cat.id), cleanFirestoreData(cat), { merge: true });
    }
    for (const prod of DEFAULT_PRODUCTS) {
      batch.set(getTenantDoc('products', prod.id), cleanFirestoreData(prod), { merge: true });
    }
    for (const cust of DEFAULT_CUSTOMERS) {
      batch.set(getTenantDoc('customers', cust.id), cleanFirestoreData(cust), { merge: true });
    }
    for (const user of DEFAULT_USERS) {
      batch.set(getTenantDoc('users', user.id), cleanFirestoreData(user), { merge: true });
    }
    for (const sale of DEFAULT_SALES) {
      batch.set(getTenantDoc('sales', sale.id), cleanFirestoreData(sale), { merge: true });
    }

    await batch.commit();
  } catch (err) {
    console.warn('Aviso ao sincronizar seed demo com Firestore:', err);
  }

  return {
    productsCount: DEFAULT_PRODUCTS.length,
    categoriesCount: DEFAULT_CATEGORIES.length,
    customersCount: DEFAULT_CUSTOMERS.length,
  };
};
