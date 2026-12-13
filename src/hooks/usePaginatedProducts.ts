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

  const [pageNumber, setPageNumber] = useState<number>(1);
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [source, setSource] = useState<'firestore' | 'local'>('firestore');

  // Cursor stack for deterministic forward/backward pagination
  const currentCursorRef = useRef<PageCursorEntry>({ cursor: null, localOffset: 0 });
  const nextCursorRef = useRef<PageCursorEntry>({ cursor: null, localOffset: 0 });
  const pageHistoryRef = useRef<PageCursorEntry[]>([]);
  const requestIdRef = useRef<number>(0);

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

  // Fetch exact count for header / dropdown / pagination summary (server aggregation)
  const refreshCount = useCallback(
    async (categoryId: string) => {
      try {
        const countVal = await fetchProductsCount(categoryId);
        setTotalCount(countVal);
      } catch {
        // ignore count error
      }
    },
    []
  );

  const loadPage = useCallback(
    async (entry: PageCursorEntry, targetPageNum: number, append = false) => {
      const reqId = ++requestIdRef.current;

      if (append) {
        setLoadingMore(true);
      } else {
        setLoading(true);
      }

      try {
        const res = await fetchProductsPage({
          pageSize,
          cursor: entry.cursor,
          localOffset: entry.localOffset,
          categoryId: selectedCategoryId,
          searchTerm: debouncedSearchTerm,
          lowStockOnly: filterLowStockOnly,
        });

        // Ignore stale out-of-order responses
        if (reqId !== requestIdRef.current) return;

        if (append) {
          setProducts((prev) => {
            const existingIds = new Set(prev.map((item) => item.id));
            const uniqueNew = res.items.filter((item) => !existingIds.has(item.id));
            return [...prev, ...uniqueNew];
          });
        } else {
          setProducts(res.items);
          currentCursorRef.current = entry;
          setPageNumber(targetPageNum);
        }

        nextCursorRef.current = {
          cursor: res.lastDoc,
          localOffset: res.nextLocalOffset,
        };
        setHasMore(res.hasMore);
        setSource(res.source);
      } catch (err) {
        if (reqId === requestIdRef.current && !append) {
          setProducts([]);
          setHasMore(false);
        }
      } finally {
        if (reqId === requestIdRef.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [pageSize, selectedCategoryId, debouncedSearchTerm, filterLowStockOnly]
  );

  // Reset to page 1 whenever filters or tenant change
  useEffect(() => {
    pageHistoryRef.current = [];
    currentCursorRef.current = { cursor: null, localOffset: 0 };
    nextCursorRef.current = { cursor: null, localOffset: 0 };
    loadPage({ cursor: null, localOffset: 0 }, 1, false);
  }, [companyId, selectedCategoryId, debouncedSearchTerm, filterLowStockOnly, loadPage]);

  // Refresh total product count when category or tenant changes (not on search keystrokes)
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
        setPageNumber(1);
        pageHistoryRef.current = [];
        return;
      }

      if (event.type === 'created') {
        const created = event.product;
        if (selectedCategoryId === 'all' || created.categoryId === selectedCategoryId) {
          setTotalCount((prev) => (prev !== null ? prev + 1 : 1));
        }

        if (matchesCurrentFilters(created) && pageNumber === 1) {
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
          if (!exists && stillMatches && pageNumber === 1) {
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
  }, [matchesCurrentFilters, pageNumber, selectedCategoryId]);

  const goToNextPage = useCallback(() => {
    if (!hasMore || loading || loadingMore) return;
    pageHistoryRef.current = [...pageHistoryRef.current, currentCursorRef.current];
    loadPage(nextCursorRef.current, pageNumber + 1, false);
  }, [hasMore, loading, loadingMore, loadPage, pageNumber]);

  const goToPrevPage = useCallback(() => {
    if (pageHistoryRef.current.length === 0 || loading || loadingMore) return;
    const history = [...pageHistoryRef.current];
    const prevEntry = history.pop()!;
    pageHistoryRef.current = history;
    loadPage(prevEntry, Math.max(1, pageNumber - 1), false);
  }, [loading, loadingMore, loadPage, pageNumber]);

  const goToFirstPage = useCallback(() => {
    pageHistoryRef.current = [];
    loadPage({ cursor: null, localOffset: 0 }, 1, false);
  }, [loadPage]);

  const loadMoreProgressive = useCallback(() => {
    if (!hasMore || loading || loadingMore) return;
    loadPage(nextCursorRef.current, pageNumber, true);
  }, [hasMore, loading, loadingMore, loadPage, pageNumber]);

  const refresh = useCallback(() => {
    pageHistoryRef.current = [];
    loadPage({ cursor: null, localOffset: 0 }, 1, false);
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
    pageNumber,
    hasMore,
    hasPrevious: pageHistoryRef.current.length > 0,
    source,
    goToNextPage,
    goToPrevPage,
    goToFirstPage,
    loadMoreProgressive,
    refresh,
    resetFilters,
  };
}
