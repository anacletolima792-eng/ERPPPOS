import React, { useState, useEffect, useCallback } from 'react';
import {
  Package,
  Plus,
  Search,
  Edit2,
  Trash2,
  ArrowUpDown,
  FileSpreadsheet,
  Barcode,
  ZoomIn,
  X,
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Loader2,
} from 'lucide-react';
import { Product, Category } from '../types';
import { formatCurrency } from '../utils/formatters';
import {
  deleteProduct,
  fetchLowStockSummary,
  exportAllProductsPaginated,
  subscribeProductMutations,
} from '../services/firestoreService';
import { usePaginatedProducts } from '../hooks/usePaginatedProducts';
import { VirtualizedProductList } from '../components/VirtualizedProductList';
import { ProductFormModal } from '../components/ProductFormModal';
import { StockMovementModal } from '../components/StockMovementModal';
import { CameraBarcodeScannerModal } from '../components/CameraBarcodeScannerModal';
import { ConfirmModal } from '../components/ConfirmModal';
import { ProductImageZoomModal } from '../components/ProductImageZoomModal';
import { LazyProductImage } from '../components/LazyProductImage';
import { hasProductImage } from '../services/imageStorageService';
import { useAuth } from '../hooks/useAuth';

interface InventoryPageProps {
  categories: Category[];
  products?: Product[];
  loading?: boolean;
}

export const InventoryPage: React.FC<InventoryPageProps> = ({ categories }) => {
  const { isAdmin, isAuthenticated, currentUser, companyId } = useAuth();

  const {
    products,
    totalCount,
    loading,
    loadingMore,
    searchTerm,
    setSearchTerm,
    filterLowStockOnly,
    setFilterLowStockOnly,
    pageNumber,
    hasMore,
    hasPrevious,
    goToNextPage,
    goToPrevPage,
    loadMoreProgressive,
  } = usePaginatedProducts({ pageSize: 50 });

  const [lowStockCount, setLowStockCount] = useState<number>(0);
  const [lowStockHasMore, setLowStockHasMore] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [exportProgressCount, setExportProgressCount] = useState<number>(0);

  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [productForMovement, setProductForMovement] = useState<Product | null>(null);
  const [productToDelete, setProductToDelete] = useState<Product | null>(null);
  const [isDeletingProduct, setIsDeletingProduct] = useState(false);
  const [isFormOpen, setIsFormOpen] = useState(false);
  const [isCameraSearchOpen, setIsCameraSearchOpen] = useState(false);
  const [zoomedProduct, setZoomedProduct] = useState<Product | null>(null);

  const loadLowStockBadge = useCallback(async () => {
    try {
      const summary = await fetchLowStockSummary(150);
      setLowStockCount(summary.items.length);
      setLowStockHasMore(summary.hasMore);
    } catch {
      // ignore badge fetch errors
    }
  }, []);

  useEffect(() => {
    if (!companyId) return;
    loadLowStockBadge();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribeProductMutations(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        loadLowStockBadge();
      }, 350);
    });
    return () => {
      if (timer) clearTimeout(timer);
      unsub();
    };
  }, [companyId, loadLowStockBadge]);

  const handleConfirmDeleteProduct = async () => {
    if (!productToDelete) return;
    try {
      setIsDeletingProduct(true);
      await deleteProduct(productToDelete.id);
      setProductToDelete(null);
    } catch (err) {
      console.error('Erro ao excluir produto:', err);
    } finally {
      setIsDeletingProduct(false);
    }
  };

  const handleExportCSV = async () => {
    if (isExporting) return;
    try {
      setIsExporting(true);
      setExportProgressCount(0);
      const allProducts = await exportAllProductsPaginated((count) => {
        setExportProgressCount(count);
      });

      const headers = [
        'Código',
        'Nome',
        'Categoria',
        'Preço Venda (R$)',
        'Preço Custo (R$)',
        'Estoque',
        'Estoque Mínimo',
        'Unidade',
        'Código de Barras',
      ];
      const rows = allProducts.map((p) => [
        `"${p.code}"`,
        `"${p.name.replace(/"/g, '""')}"`,
        `"${(p.categoryName || '').replace(/"/g, '""')}"`,
        p.price.toFixed(2),
        (p.costPrice || 0).toFixed(2),
        p.stock,
        p.minStock,
        p.unit || 'UN',
        `"${p.barcode || ''}"`,
      ]);

      const csvContent =
        '\uFEFF' + [headers.join(';'), ...rows.map((r) => r.join(';'))].join('\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `estoque_produtos_${new Date().toISOString().slice(0, 10)}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Erro ao exportar CSV:', err);
    } finally {
      setIsExporting(false);
      setExportProgressCount(0);
    }
  };

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [pageNumber]);

  const handlePrevPageClick = () => {
    goToPrevPage();
  };

  const handleNextPageClick = () => {
    goToNextPage();
  };

  const renderProductRow = useCallback(
    (p: Product) => {
      const isOutOfStock = p.stock <= 0;
      const isLowStock = p.stock > 0 && p.stock <= p.minStock;

      return (
        <div className="p-3.5 hover:bg-slate-50/80 dark:hover:bg-slate-800/60 transition-colors flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
          {/* Info */}
          <div className="flex items-center gap-3 min-w-0 flex-1">
            {/* Image Column with Product Code badge directly above it */}
            <div className="flex flex-col items-center shrink-0">
              <span className="text-[10px] font-mono font-bold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-1.5 py-0.5 rounded border border-slate-200 dark:border-slate-700 leading-none mb-1 shadow-2xs">
                {p.code}
              </span>
              {(() => {
                const prodHasImg = hasProductImage(p);
                return (
                  <div
                    onClick={(e) => {
                      if (prodHasImg) {
                        e.stopPropagation();
                        setZoomedProduct(p);
                      }
                    }}
                    className={`w-11 h-11 rounded-lg bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 flex items-center justify-center shrink-0 overflow-hidden relative group/img ${
                      prodHasImg ? 'cursor-zoom-in hover:ring-2 hover:ring-orange-400' : ''
                    }`}
                    title={prodHasImg ? 'Clique para ampliar a foto' : undefined}
                  >
                    {prodHasImg ? (
                      <>
                        <LazyProductImage
                          product={p}
                          variant="thumb"
                          alt={p.name}
                          className="w-full h-full object-cover transition-transform group-hover/img:scale-110"
                          iconClassName="w-5 h-5 text-slate-400 dark:text-slate-500"
                        />
                        <div className="absolute inset-0 bg-black/25 opacity-0 group-hover/img:opacity-100 transition-opacity flex items-center justify-center pointer-events-none">
                          <ZoomIn className="w-3.5 h-3.5 text-white drop-shadow" />
                        </div>
                      </>
                    ) : (
                      <Package className="w-5 h-5 text-slate-400 dark:text-slate-500" />
                    )}
                  </div>
                );
              })()}
            </div>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="font-extrabold text-slate-900 dark:text-slate-100 text-base sm:text-lg tracking-tight">
                  {p.name}
                </span>
                {p.categoryName && (
                  <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-100 dark:border-blue-900/60">
                    {p.categoryName}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-3 text-xs mt-1 text-slate-500 dark:text-slate-400 flex-wrap">
                <span>
                  Venda:{' '}
                  <strong className="text-blue-600 dark:text-blue-400 font-black">
                    {formatCurrency(p.price)}
                  </strong>{' '}
                  / {p.unit || 'UN'}
                </span>
                {isAdmin && p.costPrice > 0 && (
                  <>
                    <span>Custo: {formatCurrency(p.costPrice)}</span>
                    <span
                      className={`text-[11px] font-bold px-1.5 py-0.5 rounded border ${
                        p.price - p.costPrice >= 0
                          ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-800 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                          : 'bg-rose-50 dark:bg-rose-950/60 text-rose-800 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                      }`}
                    >
                      Lucro: {formatCurrency(p.price - p.costPrice)} (
                      {p.price > 0
                        ? (((p.price - p.costPrice) / p.price) * 100).toFixed(1)
                        : 0}
                      %)
                    </span>
                  </>
                )}
                {p.barcode && <span className="font-mono text-[11px]">EAN: {p.barcode}</span>}
              </div>
            </div>
          </div>

          {/* Stock status & actions */}
          <div className="flex items-center justify-between sm:justify-end gap-4 w-full sm:w-auto pt-2 sm:pt-0 border-t sm:border-t-0 border-slate-100 dark:border-slate-800">
            {/* Fixed Stock Display */}
            <div className="text-center px-2 py-0.5 min-w-[64px]">
              <span
                className={`text-sm sm:text-base font-black block leading-none ${
                  isOutOfStock
                    ? 'text-red-600 dark:text-red-400'
                    : isLowStock
                    ? 'text-orange-600 dark:text-orange-400'
                    : 'text-slate-900 dark:text-slate-100'
                }`}
              >
                {p.stock}{' '}
                <span className="text-xs font-bold text-slate-500 dark:text-slate-400">
                  {p.unit || 'UN'}
                </span>
              </span>
              <span className="text-[9px] text-slate-400 dark:text-slate-500 font-bold uppercase tracking-wider block mt-1">
                {isOutOfStock ? 'Esgotado' : isLowStock ? `Mín: ${p.minStock}` : 'ESTOQUE'}
              </span>
            </div>

            {/* Movement, Edit & Delete Buttons */}
            <div className="flex items-center gap-1">
              {(isAdmin || isAuthenticated || !!currentUser) && (
                <button
                  type="button"
                  id={`btn-movement-prod-${p.id}`}
                  onClick={() => setProductForMovement(p)}
                  className="p-2 text-slate-500 dark:text-slate-400 hover:text-emerald-600 dark:hover:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-slate-800 rounded-lg transition-colors border border-slate-200 dark:border-slate-700 hover:border-emerald-200 dark:hover:border-emerald-600 cursor-pointer shadow-2xs"
                  title="Movimentar Estoque (+ / -)"
                >
                  <ArrowUpDown className="w-4 h-4" />
                </button>
              )}
              {(isAdmin || isAuthenticated || !!currentUser) && (
                <button
                  type="button"
                  id={`btn-edit-prod-${p.id}`}
                  onClick={() => {
                    setEditingProduct(p);
                    setIsFormOpen(true);
                  }}
                  className="p-2 text-slate-500 dark:text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-slate-800 rounded-lg transition-colors border border-slate-200 dark:border-slate-700 hover:border-blue-200 dark:hover:border-blue-600 cursor-pointer shadow-2xs"
                  title="Editar Produto"
                >
                  <Edit2 className="w-4 h-4" />
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  id={`btn-delete-prod-${p.id}`}
                  onClick={() => setProductToDelete(p)}
                  className="p-2 text-slate-400 dark:text-slate-500 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-slate-800 rounded-lg transition-colors border border-slate-200 dark:border-slate-700 hover:border-red-200 dark:hover:border-red-600 cursor-pointer shadow-2xs"
                  title="Excluir Produto"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      );
    },
    [isAdmin, isAuthenticated, currentUser]
  );

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-sans flex flex-col pb-24 transition-colors">
      {/* Fixed Top Section */}
      <header className="sticky top-0 z-30 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-3 sm:px-6 py-2.5 shadow-xs space-y-2.5">
        <div className="max-w-7xl mx-auto flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-lg font-black text-slate-900 dark:text-slate-100 tracking-tight">Estoque</h1>

            {(isAdmin || isAuthenticated || !!currentUser) && (
              <button
                type="button"
                id="btn-add-product-inventory"
                onClick={() => {
                  setEditingProduct(null);
                  setIsFormOpen(true);
                }}
                className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold flex items-center gap-1.5 shadow-xs transition-all cursor-pointer shrink-0"
                title="Cadastrar Novo Produto"
              >
                <Plus className="w-4 h-4" />
                <span>Novo</span>
              </button>
            )}

            {lowStockCount > 0 && (
              <button
                type="button"
                id="btn-filter-low-stock"
                onClick={() => setFilterLowStockOnly(!filterLowStockOnly)}
                className={`px-2.5 py-1 rounded-full text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer border ${
                  filterLowStockOnly
                    ? 'bg-orange-500 text-white border-orange-600 shadow-2xs'
                    : 'bg-orange-50 dark:bg-orange-950/50 text-orange-700 dark:text-orange-400 border-orange-200 dark:border-orange-800 hover:bg-orange-100/60'
                }`}
                title="Clique para filtrar apenas itens com estoque baixo"
              >
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                <span>
                  Estoque Baixo ({lowStockCount}
                  {lowStockHasMore ? '+' : ''})
                </span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              id="btn-export-csv"
              onClick={handleExportCSV}
              disabled={isExporting}
              className="p-2 sm:px-3 sm:py-2 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-60 text-slate-700 dark:text-slate-200 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors border border-slate-200 dark:border-slate-700 shadow-2xs cursor-pointer"
              title="Exportar CSV"
            >
              {isExporting ? (
                <Loader2 className="w-4 h-4 text-emerald-600 animate-spin" />
              ) : (
                <FileSpreadsheet className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
              )}
              <span className="hidden sm:inline">
                {isExporting ? `Exportando (${exportProgressCount})...` : 'Exportar CSV'}
              </span>
            </button>
          </div>
        </div>

        {/* Search Bar */}
        <div className="max-w-7xl mx-auto">
          <div className="relative w-full flex items-center">
            <input
              type="text"
              id="input-inventory-search"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar por nome, código, código de barras ou intenção..."
              title="Busca por correspondência parcial ou intenção"
              className="w-full bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl py-2 pl-9 pr-20 text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:bg-white dark:focus:bg-slate-800 transition-all shadow-2xs"
            />
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-2.5 pointer-events-none" />

            {searchTerm && (
              <button
                type="button"
                id="btn-clear-inventory-search"
                onClick={() => setSearchTerm('')}
                className="absolute right-11 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 rounded-full hover:bg-slate-200/60 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
                title="Limpar busca"
                aria-label="Limpar busca"
              >
                <X className="w-4 h-4" />
              </button>
            )}

            <button
              type="button"
              id="btn-inventory-scan-barcode"
              onClick={() => setIsCameraSearchOpen(true)}
              title="Escanear código de barras com a câmera"
              className="absolute right-1.5 p-1.5 bg-white dark:bg-slate-700 hover:bg-orange-50 dark:hover:bg-slate-600 text-orange-600 dark:text-orange-400 rounded-md border border-slate-200 dark:border-slate-600 hover:border-orange-300 shadow-2xs transition-colors cursor-pointer"
            >
              <Barcode className="w-4.5 h-4.5" />
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto w-full px-3 sm:px-6 py-4 space-y-4">
        {/* Virtualized Products List */}
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs overflow-hidden">
          {loading && products.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto" />
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
                Carregando página do estoque...
              </p>
            </div>
          ) : products.length === 0 ? (
            <div className="py-12 text-center text-slate-400 dark:text-slate-500">
              <Package className="w-12 h-12 mx-auto stroke-1 mb-2 text-slate-300 dark:text-slate-600" />
              <p className="font-bold text-slate-700 dark:text-slate-300 text-sm">
                Nenhum produto encontrado
              </p>
              <p className="text-xs text-slate-400 dark:text-slate-500 mt-1">
                {searchTerm || filterLowStockOnly
                  ? 'Ajuste os filtros de busca para visualizar os itens.'
                  : 'Cadastre seu primeiro produto para iniciar o estoque.'}
              </p>
              {(isAdmin || isAuthenticated || !!currentUser) && !searchTerm && !filterLowStockOnly && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingProduct(null);
                    setIsFormOpen(true);
                  }}
                  className="mt-3 px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold inline-flex items-center gap-1.5 shadow-xs cursor-pointer transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  <span>Cadastrar Primeiro Produto</span>
                </button>
              )}
            </div>
          ) : (
            <VirtualizedProductList
              items={products}
              getItemKey={(p) => p.id}
              renderItem={(p) => renderProductRow(p)}
              scrollMode="window"
              layout="list"
              estimatedRowHeight={88}
              overscanRows={4}
              divideList={true}
            />
          )}
        </div>

        {/* Pagination & Progressive Loading Bar */}
        {products.length > 0 && (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 px-4 py-3 shadow-2xs flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="text-xs text-slate-600 dark:text-slate-400 font-medium text-center sm:text-left">
              Exibindo <strong className="text-slate-900 dark:text-slate-100">{products.length}</strong>{' '}
              {products.length === 1 ? 'produto' : 'produtos'}
              {totalCount !== null && !searchTerm && !filterLowStockOnly && (
                <>
                  {' '}
                  de <strong className="text-slate-900 dark:text-slate-100">{totalCount}</strong> cadastrados
                </>
              )}{' '}
              • <span className="font-bold text-blue-600 dark:text-blue-400">Página {pageNumber}</span>
            </div>

            <div className="flex items-center gap-2 flex-wrap justify-center">
              <button
                type="button"
                id="btn-inventory-prev-page"
                onClick={handlePrevPageClick}
                disabled={!hasPrevious || loading || loadingMore}
                className="px-3 py-1.5 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-slate-700 dark:text-slate-200 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer border border-slate-200 dark:border-slate-700"
              >
                <ChevronLeft className="w-3.5 h-3.5" />
                <span>Anterior</span>
              </button>

              {hasMore && (
                <button
                  type="button"
                  id="btn-inventory-load-more"
                  onClick={loadMoreProgressive}
                  disabled={loading || loadingMore}
                  className="px-3 py-1.5 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 disabled:opacity-50 text-blue-700 dark:text-blue-300 rounded-lg text-xs font-bold flex items-center gap-1.5 transition-colors cursor-pointer border border-blue-200 dark:border-blue-800"
                >
                  {loadingMore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>{loadingMore ? 'Carregando...' : 'Carregar +50'}</span>
                </button>
              )}

              <button
                type="button"
                id="btn-inventory-next-page"
                onClick={handleNextPageClick}
                disabled={!hasMore || loading || loadingMore}
                className="px-3 py-1.5 bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-40 disabled:cursor-not-allowed text-white dark:text-slate-900 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer"
              >
                <span>Próxima</span>
                <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}
      </main>

      <ProductFormModal
        isOpen={isFormOpen}
        onClose={() => setIsFormOpen(false)}
        productToEdit={editingProduct}
        categories={categories}
      />

      {/* Stock Movement Modal for direct adjustments */}
      <StockMovementModal
        isOpen={Boolean(productForMovement)}
        onClose={() => setProductForMovement(null)}
        product={productForMovement}
      />

      {/* Camera Barcode Scanner for Inventory Lookup */}
      <CameraBarcodeScannerModal
        isOpen={isCameraSearchOpen}
        onClose={() => setIsCameraSearchOpen(false)}
        onScan={(scanned) => {
          setSearchTerm(scanned);
        }}
        title="Buscar Produto no Estoque"
        subtitle="Aponte a câmera para o código de barras para localizar o produto no catálogo"
      />

      {/* Confirmation Modal for Direct Delete */}
      <ConfirmModal
        isOpen={Boolean(productToDelete)}
        title="Excluir Produto"
        message="Tem certeza de que deseja remover permanentemente este produto do estoque?"
        itemName={productToDelete ? `${productToDelete.name} (${productToDelete.code})` : undefined}
        confirmText="Sim, Excluir"
        cancelText="Cancelar"
        isLoading={isDeletingProduct}
        onConfirm={handleConfirmDeleteProduct}
        onClose={() => setProductToDelete(null)}
      />

      {/* Product Image Zoom Modal (carrega principal 400x400 sob demanda) */}
      {zoomedProduct && hasProductImage(zoomedProduct) && (
        <ProductImageZoomModal
          isOpen={Boolean(zoomedProduct)}
          onClose={() => setZoomedProduct(null)}
          product={zoomedProduct}
          productName={zoomedProduct.name}
          productCode={zoomedProduct.code}
          productPrice={zoomedProduct.price}
          productStock={zoomedProduct.stock}
          productUnit={zoomedProduct.unit}
          categoryName={zoomedProduct.categoryName}
        />
      )}
    </div>
  );
};
