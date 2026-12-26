import { useState, useEffect, useRef, useCallback } from 'react';
import { QueryDocumentSnapshot, DocumentData } from 'firebase/firestore';
import { Product } from '../types';
import {
  fetchProductsPage,
  fetchProductsCount,
  subscribeProductMutations,
  ProductMutationEvent,
} from '../services/firestoreService';
import { filterProductsSemantically } from '../utils/semanticSearch';
import { useAuth } from './useAuth';

export interface UsePaginatedProductsOptions {
  pageSize?: number;
  initialCategoryId?: string;
  initialLowStockOnly?: boolean;
}

interface PageCursorEntry {
  cursor: QueryDocumentSnapshot<DocumentData> | null;
  localOffset: number;
  searchCursorMode?: 'prefix' | 'scan';
  searchNamePrefix?: string;
}

export function usePaginatedProducts({
  pageSize = 50,
  initialCategoryId = 'all',
  initialLowStockOnly = false,
}: UsePaginatedProductsOptions = {}) {
  const { companyId } = useAuth();

  const [products, setProducts] = useState<Product[]>([]);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);

  const [searchTerm, setSearchTerm] = useState<string>('');
  const [debouncedSearchTerm, setDebouncedSearchTerm] = useState<string>('');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>(initialCategoryId);
  const [filterLowStockOnly, setFilterLowStockOnly] = useState<boolean>(initialLowStockOnly);

  const [hasMore, setHasMore] = useState<boolean>(false);
  const [source, setSource] = useState<'firestore' | 'local'>('firestore');

  // Cursor state & synchronous lock for deterministic infinite scroll (startAfter + limit)
  const nextCursorRef = useRef<PageCursorEntry>({ cursor: null, localOffset: 0 });
  const requestIdRef = useRef<number>(0);
  const loadingMoreLockRef = useRef<boolean>(false);

  // Debounce search input (immediate when cleared)
  useEffect(() => {
    if (!searchTerm.trim()) {
      setDebouncedSearchTerm('');
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSearchTerm(searchTerm);
    }, 260);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const matchesCurrentFilters = useCallback(
    (product: Product): boolean => {
      if (selectedCategoryId !== 'all' && product.categoryId !== selectedCategoryId) {
        return false;
      }
      if (filterLowStockOnly && product.stock > product.minStock) {
        return false;
      }
      if (debouncedSearchTerm.trim()) {
        return filterProductsSemantically([product], debouncedSearchTerm).length > 0;
      }
      return true;
    },
    [selectedCategoryId, filterLowStockOnly, debouncedSearchTerm]
  );

  // Fetch exact count for CategoryDropdown server aggregation
  const refreshCount = useCallback(async (categoryId: string) => {
    try {
      const countVal = await fetchProductsCount(categoryId);
      setTotalCount(countVal);
    } catch {
      // ignore count error
    }
  }, []);

  const loadPage = useCallback(
    async (entry: PageCursorEntry, append = false) => {
      const reqId = ++requestIdRef.current;

      if (append) {
        loadingMoreLockRef.current = true;
        setLoadingMore(true);
      } else {
        loadingMoreLockRef.current = false;
        setLoading(true);
        setLoadingMore(false);
      }

      try {
        const res = await fetchProductsPage({
          pageSize,
          cursor: entry.cursor,
          localOffset: entry.localOffset,
          categoryId: selectedCategoryId,
          searchTerm: debouncedSearchTerm,
          lowStockOnly: filterLowStockOnly,
          searchCursorMode: entry.searchCursorMode,
          searchNamePrefix: entry.searchNamePrefix,
        });

        // Ignore stale out-of-order responses
        if (reqId !== requestIdRef.current) return;

        if (append) {
          setProducts((prev) => {
            const existingIds = new Set(prev.map((item) => item.id));
            const uniqueNew = res.items.filter((item) => !existingIds.has(item.id));
            if (uniqueNew.length === 0) return prev;
            return [...prev, ...uniqueNew];
          });
        } else {
          setProducts(res.items);
        }

        const canContinue =
          res.source === 'local' ? res.hasMore : Boolean(res.hasMore && res.lastDoc);

        nextCursorRef.current = {
          cursor: res.lastDoc,
          localOffset: res.nextLocalOffset,
          searchCursorMode: res.searchCursorMode,
          searchNamePrefix: res.searchNamePrefix,
        };
        setHasMore(canContinue);
        setSource(res.source);
      } catch {
        if (reqId === requestIdRef.current) {
          if (!append) {
            setProducts([]);
          }
          setHasMore(false);
        }
      } finally {
        if (reqId === requestIdRef.current) {
          loadingMoreLockRef.current = false;
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [pageSize, selectedCategoryId, debouncedSearchTerm, filterLowStockOnly]
  );

  // Reset list & load initial 50 items whenever filters or tenant change
  useEffect(() => {
    nextCursorRef.current = { cursor: null, localOffset: 0 };
    loadPage({ cursor: null, localOffset: 0 }, false);
  }, [companyId, selectedCategoryId, debouncedSearchTerm, filterLowStockOnly, loadPage]);

  // Refresh total product count when category or tenant changes (used by CategoryDropdown)
  useEffect(() => {
    if (!companyId) return;
    refreshCount(selectedCategoryId);
  }, [companyId, selectedCategoryId, refreshCount]);

  // Targeted real-time updates on mutations without re-fetching full collection
  useEffect(() => {
    const unsubscribe = subscribeProductMutations((event: ProductMutationEvent) => {
      if (event.type === 'cleared') {
        setProducts([]);
        setTotalCount(0);
        setHasMore(false);
        nextCursorRef.current = { cursor: null, localOffset: 0 };
        return;
      }

      if (event.type === 'created') {
        const created = event.product;
        if (selectedCategoryId === 'all' || created.categoryId === selectedCategoryId) {
          setTotalCount((prev) => (prev !== null ? prev + 1 : 1));
        }

        if (matchesCurrentFilters(created)) {
          setProducts((prev) => {
            if (prev.some((p) => p.id === created.id)) {
              return prev.map((p) => (p.id === created.id ? created : p));
            }
            const next = [created, ...prev];
            next.sort((a, b) => {
              const cmp = (a.name || '').localeCompare(b.name || '', 'pt-BR');
              return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
            });
            return next;
          });
        }
        return;
      }

      if (event.type === 'updated') {
        const updated = event.product;
        setProducts((prev) => {
          const exists = prev.some((p) => p.id === updated.id);
          const stillMatches = matchesCurrentFilters(updated);

          if (exists && !stillMatches) {
            return prev.filter((p) => p.id !== updated.id);
          }
          if (exists && stillMatches) {
            return prev.map((p) => (p.id === updated.id ? updated : p));
          }
          if (!exists && stillMatches) {
            const next = [updated, ...prev];
            next.sort((a, b) => {
              const cmp = (a.name || '').localeCompare(b.name || '', 'pt-BR');
              return cmp !== 0 ? cmp : a.id.localeCompare(b.id);
            });
            return next;
          }
          return prev;
        });
        return;
      }

      if (event.type === 'deleted') {
        setProducts((prev) => prev.filter((p) => p.id !== event.productId));
        setTotalCount((prev) => (prev !== null ? Math.max(0, prev - 1) : prev));
        return;
      }

      if (event.type === 'stock_adjusted') {
        setProducts((prev) =>
          prev.map((p) => {
            if (p.id !== event.productId) return p;
            const nextStock =
              event.newStock !== undefined
                ? event.newStock
                : Math.max(0, (p.stock || 0) + event.delta);
            return {
              ...p,
              stock: nextStock,
              updatedAt: event.updatedAt,
            };
          })
        );
      }
    });

    return () => unsubscribe();
  }, [matchesCurrentFilters, selectedCategoryId]);

  const loadMoreProgressive = useCallback(() => {
    if (!hasMore || loading || loadingMore || loadingMoreLockRef.current) return;
    loadPage(nextCursorRef.current, true);
  }, [hasMore, loading, loadingMore, loadPage]);

  const refresh = useCallback(() => {
    nextCursorRef.current = { cursor: null, localOffset: 0 };
    loadPage({ cursor: null, localOffset: 0 }, false);
    refreshCount(selectedCategoryId);
  }, [loadPage, refreshCount, selectedCategoryId]);

  const resetFilters = useCallback(() => {
    setSearchTerm('');
    setDebouncedSearchTerm('');
    setSelectedCategoryId('all');
    setFilterLowStockOnly(false);
  }, []);

  return {
    products,
    totalCount,
    loading,
    loadingMore,
    searchTerm,
    setSearchTerm,
    debouncedSearchTerm,
    selectedCategoryId,
    setSelectedCategoryId,
    filterLowStockOnly,
    setFilterLowStockOnly,
    hasMore,
    source,
    loadMoreProgressive,
    refresh,
    resetFilters,
  };
}

