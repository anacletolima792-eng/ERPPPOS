import React, { useState, useRef, useCallback, useEffect } from 'react';
import {
  Search,
  Barcode,
  LayoutGrid,
  List,
  PackageX,
  X,
  ChevronLeft,
  ChevronRight,
  Loader2,
} from 'lucide-react';
import { Product, Category, Sale } from '../types';
import { usePaginatedProducts } from '../hooks/usePaginatedProducts';
import { VirtualizedProductList } from '../components/VirtualizedProductList';
import { Header } from '../components/Header';
import { ActionBanner } from '../components/ActionBanner';
import { ProductCard } from '../components/ProductCard';
import { CartDrawerModal } from '../components/CartDrawerModal';
import { CheckoutModal } from '../components/CheckoutModal';
import { ReceiptModal } from '../components/ReceiptModal';
import { OperatorSwitchModal } from '../components/OperatorSwitchModal';
import { CustomerSelectModal } from '../components/CustomerSelectModal';
import { BarcodeScannerModal } from '../components/BarcodeScannerModal';
import { CategoryDropdown } from '../components/CategoryDropdown';

interface PDVPageProps {
  categories: Category[];
  products?: Product[];
  loading?: boolean;
}

export const PDVPage: React.FC<PDVPageProps> = ({ categories }) => {
  const {
    products,
    totalCount,
    loading,
    loadingMore,
    searchTerm,
    setSearchTerm,
    selectedCategoryId,
    setSelectedCategoryId,
    pageNumber,
    hasMore,
    hasPrevious,
    goToNextPage,
    goToPrevPage,
    loadMoreProgressive,
  } = usePaginatedProducts({ pageSize: 50 });

  const [viewMode, setViewMode] = useState<'grid' | 'list'>('list');
  const scrollContainerRef = useRef<HTMLElement | null>(null);

  // Modals state
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [isReceiptOpen, setIsReceiptOpen] = useState(false);
  const [completedSale, setCompletedSale] = useState<Sale | null>(null);
  const [isOperatorModalOpen, setIsOperatorModalOpen] = useState(false);
  const [isCustomerModalOpen, setIsCustomerModalOpen] = useState(false);
  const [isScannerOpen, setIsScannerOpen] = useState(false);

  const handleSaleCompleted = (sale: Sale) => {
    setCompletedSale(sale);
    setIsReceiptOpen(true);
  };

  useEffect(() => {
    if (scrollContainerRef.current) {
      scrollContainerRef.current.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [pageNumber]);

  const renderProductCard = useCallback(
    (product: Product) => (
      <ProductCard product={product} viewMode={viewMode} />
    ),
    [viewMode]
  );

  return (
    <div className="h-[100dvh] bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-sans flex flex-col overflow-hidden pb-16 sm:pb-20 transition-colors">
      {/* Fixed Top Controls Section */}
      <div className="shrink-0 bg-slate-50 dark:bg-slate-950 z-20 border-b border-slate-200/80 dark:border-slate-800 shadow-2xs transition-colors">
        {/* Top Header */}
        <Header
          onOpenOperatorModal={() => setIsOperatorModalOpen(true)}
          onOpenCustomerModal={() => setIsCustomerModalOpen(true)}
        />

        {/* Prominent Action Banner */}
        <ActionBanner
          onOpenCart={() => setIsCartOpen(true)}
          onOpenCheckout={() => setIsCheckoutOpen(true)}
        />

        {/* Search, Scanner, View Toggle & Category Dropdown */}
        <div className="max-w-7xl mx-auto w-full px-3 sm:px-6 pt-2 pb-2.5 flex flex-col gap-2">
          {/* Controls Bar: Search & Action Icons on the SAME line */}
          <div className="flex items-center gap-2">
            {/* Search Input */}
            <div className="relative flex-1 min-w-0">
              <input
                type="text"
                id="input-pdv-search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                placeholder="Buscar por nome, código, bipar ou intenção..."
                title="Busca por correspondência parcial ou intenção"
                className="w-full bg-white dark:bg-slate-900 sm:bg-slate-100 dark:sm:bg-slate-800/80 border border-slate-200 dark:border-slate-700 rounded-lg py-2 pl-9 sm:pl-10 pr-9 text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:bg-white dark:focus:bg-slate-800 transition-all shadow-2xs"
              />
              <Search className="w-4 h-4 text-slate-400 dark:text-slate-500 absolute left-3 top-2.5" />
              {searchTerm && (
                <button
                  type="button"
                  id="btn-clear-pdv-search"
                  onClick={() => setSearchTerm('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-1 rounded-full hover:bg-slate-200/60 dark:hover:bg-slate-700/60 transition-colors cursor-pointer"
                  title="Limpar busca"
                  aria-label="Limpar busca"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {/* Barcode Scanner Button */}
              <button
                type="button"
                id="btn-open-barcode"
                onClick={() => setIsScannerOpen(true)}
                className="p-2 bg-white dark:bg-slate-900 hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700 rounded-lg transition-colors flex items-center justify-center text-xs font-bold shadow-2xs cursor-pointer h-9 w-9 sm:w-auto sm:px-3"
                title="Leitor de Código de Barras"
              >
                <Barcode className="w-4 h-4 text-blue-600 dark:text-blue-400 stroke-[2.2]" />
                <span className="hidden md:inline">Scanner</span>
              </button>

              {/* View Mode Toggle */}
              <div className="flex items-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 rounded-lg p-0.5 shadow-2xs h-9">
                <button
                  type="button"
                  id="btn-view-list"
                  onClick={() => setViewMode('list')}
                  className={`p-1.5 rounded-md text-xs transition-colors cursor-pointer ${
                    viewMode === 'list'
                      ? 'bg-blue-600 text-white font-bold'
                      : 'text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300'
                  }`}
                  title="Visualização em Lista"
                >
                  <List className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  id="btn-view-grid"
                  onClick={() => setViewMode('grid')}
                  className={`p-1.5 rounded-md text-xs transition-colors cursor-pointer ${
                    viewMode === 'grid'
                      ? 'bg-blue-600 text-white font-bold'
                      : 'text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300'
                  }`}
                  title="Visualização em Grade"
                >
                  <LayoutGrid className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>

          {/* Category Dropdown Filter */}
          <CategoryDropdown
            categories={categories}
            products={products}
            totalProductsCount={selectedCategoryId === 'all' ? totalCount : undefined}
            selectedCategoryId={selectedCategoryId}
            onSelectCategory={setSelectedCategoryId}
          />
        </div>
      </div>

      {/* Scrollable Virtualized Products Area */}
      <main
        ref={scrollContainerRef}
        className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 py-2.5 max-w-7xl mx-auto w-full"
      >
        {loading && products.length === 0 ? (
          <div className="py-16 text-center space-y-2">
            <div className="w-8 h-8 border-3 border-blue-600 border-t-transparent rounded-full animate-spin mx-auto" />
            <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
              Carregando catálogo do Firestore...
            </p>
          </div>
        ) : products.length === 0 ? (
          <div className="p-8 text-center bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 my-4 space-y-3 shadow-xs">
            <PackageX className="w-12 h-12 mx-auto text-slate-300 dark:text-slate-600 stroke-1" />
            <div>
              <h4 className="font-bold text-slate-800 dark:text-slate-200 text-sm">
                Nenhum produto encontrado
              </h4>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto mt-1">
                {searchTerm
                  ? `Nenhum resultado para "${searchTerm}". Tente outro termo ou código.`
                  : 'Nenhum produto cadastrado no catálogo para venda.'}
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-3 pb-6">
            <VirtualizedProductList
              items={products}
              getItemKey={(p) => p.id}
              renderItem={renderProductCard}
              scrollMode="container"
              scrollContainerRef={scrollContainerRef}
              layout={viewMode}
              estimatedRowHeight={viewMode === 'grid' ? 220 : 74}
              rowGap={viewMode === 'grid' ? 10 : 8}
              overscanRows={4}
            />

            {/* Pagination & Progressive Loading Bar */}
            <div className="bg-white dark:bg-slate-900 rounded-xl border border-slate-200 dark:border-slate-800 px-3 py-2.5 flex flex-col sm:flex-row items-center justify-between gap-2 shadow-2xs">
              <span className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 font-medium">
                Exibindo <strong className="text-slate-800 dark:text-slate-100">{products.length}</strong>
                {totalCount !== null && !searchTerm && (
                  <>
                    {' '}
                    de <strong className="text-slate-800 dark:text-slate-100">{totalCount}</strong>
                  </>
                )}{' '}
                • <strong className="text-blue-600 dark:text-blue-400">Página {pageNumber}</strong>
              </span>

              <div className="flex items-center gap-1.5 flex-wrap justify-center">
                <button
                  type="button"
                  id="btn-pdv-prev-page"
                  onClick={goToPrevPage}
                  disabled={!hasPrevious || loading || loadingMore}
                  className="px-2.5 py-1 bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 disabled:opacity-40 disabled:cursor-not-allowed text-slate-700 dark:text-slate-200 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  <span>Anterior</span>
                </button>

                {hasMore && (
                  <button
                    type="button"
                    id="btn-pdv-load-more"
                    onClick={loadMoreProgressive}
                    disabled={loading || loadingMore}
                    className="px-2.5 py-1 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 disabled:opacity-50 text-blue-700 dark:text-blue-300 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer border border-blue-200 dark:border-blue-800"
                  >
                    {loadingMore && <Loader2 className="w-3 h-3 animate-spin" />}
                    <span>{loadingMore ? 'Carregando...' : 'Carregar +50'}</span>
                  </button>
                )}

                <button
                  type="button"
                  id="btn-pdv-next-page"
                  onClick={goToNextPage}
                  disabled={!hasMore || loading || loadingMore}
                  className="px-2.5 py-1 bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-slate-200 disabled:opacity-40 disabled:cursor-not-allowed text-white dark:text-slate-900 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <span>Próxima</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Global Modals */}
      <CartDrawerModal
        isOpen={isCartOpen}
        onClose={() => setIsCartOpen(false)}
        onOpenCheckout={() => {
          setIsCartOpen(false);
          setIsCheckoutOpen(true);
        }}
        onOpenCustomerSelect={() => setIsCustomerModalOpen(true)}
        onReturnCompleted={handleSaleCompleted}
        products={products}
      />

      <CheckoutModal
        isOpen={isCheckoutOpen}
        onClose={() => setIsCheckoutOpen(false)}
        onSaleComplete={handleSaleCompleted}
      />

      <ReceiptModal
        isOpen={isReceiptOpen}
        sale={completedSale}
        onClose={() => setIsReceiptOpen(false)}
      />

      <OperatorSwitchModal
        isOpen={isOperatorModalOpen}
        onClose={() => setIsOperatorModalOpen(false)}
      />

      <CustomerSelectModal
        isOpen={isCustomerModalOpen}
        onClose={() => setIsCustomerModalOpen(false)}
      />

      <BarcodeScannerModal
        isOpen={isScannerOpen}
        products={products}
        onClose={() => setIsScannerOpen(false)}
      />
    </div>
  );
};
