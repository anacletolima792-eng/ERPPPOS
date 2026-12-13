import React, { useState, useMemo, useEffect, useCallback } from 'react';
import {
  TrendingUp,
  AlertTriangle,
  Calendar,
  Layers,
  ArrowUpRight,
  Package,
  Coins,
  CalendarDays,
  X,
  Receipt,
  Loader2,
} from 'lucide-react';
import { Product, Sale } from '../types';
import {
  formatCurrency,
  formatDateOnly,
  formatMonthYear,
} from '../utils/formatters';
import { useAuth } from '../hooks/useAuth';
import {
  fetchDashboardStockMetrics,
  fetchLowStockSummary,
  fetchProductsByIds,
  calculateFullInventoryValuation,
  subscribeProductMutations,
  DashboardStockMetrics,
} from '../services/firestoreService';
import {
  DateFilterModal,
  DateFilterConfig,
} from '../components/DateFilterModal';
import { DateFilterBar } from '../components/DateFilterBar';
import { CategorySalesModal } from '../components/CategorySalesModal';
import { AllSoldProductsModal } from '../components/AllSoldProductsModal';
import { LowStockProductsModal } from '../components/LowStockProductsModal';

interface DashboardPageProps {
  sales: Sale[];
  products?: Product[];
  onNavigateToInventory?: () => void;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({
  sales,
  products: propProducts,
  onNavigateToInventory,
}) => {
  const { isAdmin, companyId } = useAuth();

  const getTodayStr = () => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  };

  const getMonthStr = () => {
    const d = new Date();
    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    return `${year}-${month}`;
  };

  const [dateFilter, setDateFilter] = useState<DateFilterConfig>({
    type: 'today',
    customDate: getTodayStr(),
    customMonth: getMonthStr(),
  });

  const [isCalendarOpen, setIsCalendarOpen] = useState(false);
  const [isCategorySalesOpen, setIsCategorySalesOpen] = useState(false);
  const [isAllSoldProductsOpen, setIsAllSoldProductsOpen] = useState(false);
  const [isLowStockModalOpen, setIsLowStockModalOpen] = useState(false);

  const [stockMetrics, setStockMetrics] = useState<DashboardStockMetrics | null>(null);
  const [isCalculatingValuation, setIsCalculatingValuation] = useState(false);
  const [lowStockProducts, setLowStockProducts] = useState<Product[]>([]);
  const [lowStockHasMore, setLowStockHasMore] = useState(false);
  const [salesProductsMap, setSalesProductsMap] = useState<Map<string, Product>>(new Map());

  const loadDashboardStockData = useCallback(async () => {
    if (propProducts && propProducts.length > 0) {
      setStockMetrics({
        totalProducts: propProducts.length,
        totalStockUnits: propProducts.reduce((sum, p) => sum + (p.stock || 0), 0),
        totalSaleValue: propProducts.reduce((sum, p) => sum + (p.stock || 0) * (p.price || 0), 0),
        totalCostValue: propProducts.reduce((sum, p) => sum + (p.stock || 0) * (p.costPrice || 0), 0),
        isPartialEstimate: false,
      });
      setLowStockProducts(propProducts.filter((p) => p.stock <= p.minStock));
      setLowStockHasMore(false);
      return;
    }

    try {
      const [metrics, lowSummary] = await Promise.all([
        fetchDashboardStockMetrics(),
        fetchLowStockSummary(150),
      ]);
      setStockMetrics(metrics);
      setLowStockProducts(lowSummary.items);
      setLowStockHasMore(lowSummary.hasMore);
    } catch (err) {
      console.warn('Erro ao carregar métricas de estoque do Dashboard:', err);
    }
  }, [propProducts]);

  useEffect(() => {
    loadDashboardStockData();

    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    const unsub = subscribeProductMutations(() => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        loadDashboardStockData();
      }, 300);
    });

    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      unsub();
    };
  }, [companyId, loadDashboardStockData]);

  // Enrich product metadata (costPrice / categoryName) only for items present in sales
  useEffect(() => {
    if (propProducts && propProducts.length > 0) {
      const map = new Map<string, Product>();
      propProducts.forEach((p) => map.set(p.id, p));
      setSalesProductsMap(map);
      return;
    }

    const ids: string[] = [];
    sales.forEach((s) => {
      (s.items || []).forEach((it) => {
        if (it.productId) ids.push(it.productId);
      });
    });

    if (ids.length === 0) return;
    let active = true;
    fetchProductsByIds(ids).then((resolved) => {
      if (active) setSalesProductsMap(resolved);
    });
    return () => {
      active = false;
    };
  }, [sales, propProducts]);

  const products = useMemo(() => {
    if (propProducts && propProducts.length > 0) return propProducts;
    return Array.from(salesProductsMap.values());
  }, [propProducts, salesProductsMap]);

  const handleCalculateFullValuation = async () => {
    if (isCalculatingValuation) return;
    try {
      setIsCalculatingValuation(true);
      const val = await calculateFullInventoryValuation();
      setStockMetrics({
        totalProducts: val.totalProducts,
        totalStockUnits: val.totalUnits,
        totalSaleValue: val.totalSaleValue,
        totalCostValue: val.totalCostValue,
        isPartialEstimate: false,
      });
    } catch (err) {
      console.error('Erro ao calcular patrimônio completo:', err);
    } finally {
      setIsCalculatingValuation(false);
    }
  };

  // Filter sales by selected period (excluding canceled sales)
  const filteredSales = useMemo(() => {
    const activeSales = sales.filter((s) => s.status !== 'canceled');
    const now = new Date();

    return activeSales.filter((s) => {
      const saleDate = new Date(s.createdAt);

      if (dateFilter.type === 'today') {
        return saleDate.toDateString() === now.toDateString();
      }
      if (dateFilter.type === '7days') {
        const diff = (now.getTime() - saleDate.getTime()) / (1000 * 3600 * 24);
        return diff <= 7 && saleDate <= now;
      }
      if (dateFilter.type === 'month') {
        return (
          saleDate.getMonth() === now.getMonth() &&
          saleDate.getFullYear() === now.getFullYear()
        );
      }
      if (dateFilter.type === 'custom_day' && dateFilter.customDate) {
        const y = saleDate.getFullYear();
        const m = String(saleDate.getMonth() + 1).padStart(2, '0');
        const d = String(saleDate.getDate()).padStart(2, '0');
        return `${y}-${m}-${d}` === dateFilter.customDate;
      }
      if (dateFilter.type === 'custom_month' && dateFilter.customMonth) {
        const y = saleDate.getFullYear();
        const m = String(saleDate.getMonth() + 1).padStart(2, '0');
        return `${y}-${m}` === dateFilter.customMonth;
      }
      if (dateFilter.type === 'custom_range') {
        const t = saleDate.getTime();
        const startT = dateFilter.customRangeStart
          ? new Date(`${dateFilter.customRangeStart}T00:00:00`).getTime()
          : 0;
        const endT = dateFilter.customRangeEnd
          ? new Date(`${dateFilter.customRangeEnd}T23:59:59.999`).getTime()
          : Infinity;
        return t >= startT && t <= endT;
      }
      return true; // 'all'
    });
  }, [sales, dateFilter]);

  // Aggregate Metrics
  const totalRevenue = useMemo(() => {
    return filteredSales.reduce((sum, s) => sum + s.total, 0);
  }, [filteredSales]);

  const totalCost = useMemo(() => {
    const productCostMap = new Map<string, number>();
    products.forEach((p) => {
      productCostMap.set(p.id, p.costPrice || 0);
    });

    return filteredSales.reduce((sum, s) => {
      if (typeof s.totalCost === 'number' && s.totalCost > 0) {
        return sum + s.totalCost;
      }
      const calculatedCost = (s.items || []).reduce((itemSum, item) => {
        const itemCost = item.costPrice || productCostMap.get(item.productId) || 0;
        return itemSum + itemCost * item.quantity;
      }, 0);
      return sum + calculatedCost;
    }, 0);
  }, [filteredSales, products]);

  const grossProfit = totalRevenue - totalCost;
  const costPercentage = totalRevenue > 0 ? (totalCost / totalRevenue) * 100 : 0;
  const profitMargin = totalRevenue > 0 ? (grossProfit / totalRevenue) * 100 : 0;

  const salesCount = filteredSales.length;

  const averageTicket = salesCount > 0 ? totalRevenue / salesCount : 0;

  // Payment Methods written breakdown (no chart)
  const paymentMethodsSummary = useMemo(() => {
    const methodsConfig = [
      { id: 'dinheiro', name: 'Dinheiro', color: '#f97316' },
      { id: 'pix', name: 'PIX', color: '#0ea5e9' },
      { id: 'credito', name: 'Cartão de Crédito', color: '#10b981' },
      { id: 'debito', name: 'Cartão de Débito', color: '#8b5cf6' },
      { id: 'prazo', name: 'A Prazo', color: '#eab308' },
    ];

    const statsMap = new Map<string, { total: number; count: number }>();
    let totalAll = 0;

    filteredSales.forEach((sale) => {
      const method = (sale.paymentMethod || 'outros').toLowerCase();
      const current = statsMap.get(method) || { total: 0, count: 0 };
      statsMap.set(method, {
        total: current.total + sale.total,
        count: current.count + 1,
      });
      totalAll += sale.total;
    });

    const standard = methodsConfig.map((m) => {
      const stat = statsMap.get(m.id) || { total: 0, count: 0 };
      const percentage = totalAll > 0 ? (stat.total / totalAll) * 100 : 0;
      return {
        ...m,
        total: stat.total,
        count: stat.count,
        percentage,
      };
    });

    const extras: Array<{ id: string; name: string; color: string; total: number; count: number; percentage: number }> = [];
    statsMap.forEach((stat, key) => {
      if (!methodsConfig.some((m) => m.id === key)) {
        extras.push({
          id: key,
          name: key.charAt(0).toUpperCase() + key.slice(1),
          color: '#64748b',
          total: stat.total,
          count: stat.count,
          percentage: totalAll > 0 ? (stat.total / totalAll) * 100 : 0,
        });
      }
    });

    return [...standard, ...extras];
  }, [filteredSales]);

  // Chart 3: Top Selling Products (Name, Quantity, Revenue, Cost, Profit)
  const topProductsData = useMemo(() => {
    const productCostMap = new Map<string, number>();
    products.forEach((p) => {
      productCostMap.set(p.id, p.costPrice || 0);
    });

    const map = new Map<
      string,
      { name: string; quantity: number; revenue: number; cost: number; profit: number }
    >();

    filteredSales.forEach((sale) => {
      (sale.items || []).forEach((item) => {
        const key = item.productId || item.productName;
        const current = map.get(key) || {
          name: item.productName,
          quantity: 0,
          revenue: 0,
          cost: 0,
          profit: 0,
        };
        const unitCost =
          item.costPrice !== undefined && item.costPrice > 0
            ? item.costPrice
            : productCostMap.get(item.productId) || 0;
        const lineCost = unitCost * item.quantity;
        const lineRev = item.total;

        map.set(key, {
          name: item.productName,
          quantity: current.quantity + item.quantity,
          revenue: current.revenue + lineRev,
          cost: current.cost + lineCost,
          profit: current.profit + (lineRev - lineCost),
        });
      });
    });

    return Array.from(map.values())
      .sort((a, b) => b.quantity - a.quantity);
  }, [filteredSales, products]);

  // Category Sales Preview for Dashboard
  const categorySalesPreview = useMemo(() => {
    const productInfoMap = new Map<
      string,
      { categoryName: string; costPrice: number }
    >();
    products.forEach((p) => {
      productInfoMap.set(p.id, {
        categoryName: p.categoryName || 'Sem Categoria',
        costPrice: p.costPrice || 0,
      });
    });

    const catMap = new Map<
      string,
      { name: string; revenue: number; cost: number; profit: number; quantity: number }
    >();

    filteredSales.forEach((sale) => {
      (sale.items || []).forEach((item) => {
        const prod = productInfoMap.get(item.productId);
        const catName = prod?.categoryName || 'Sem Categoria';
        const unitCost =
          item.costPrice !== undefined && item.costPrice > 0
            ? item.costPrice
            : prod?.costPrice || 0;
        const rev = item.total;
        const cst = unitCost * item.quantity;

        const current = catMap.get(catName) || {
          name: catName,
          revenue: 0,
          cost: 0,
          profit: 0,
          quantity: 0,
        };

        catMap.set(catName, {
          name: catName,
          revenue: current.revenue + rev,
          cost: current.cost + cst,
          profit: current.profit + (rev - cst),
          quantity: current.quantity + item.quantity,
        });
      });
    });

    return Array.from(catMap.values()).sort((a, b) => b.revenue - a.revenue);
  }, [filteredSales, products]);

  // Totais Gerais de Estoque obtidos via agregação no servidor (ou lote paginado sob demanda)
  const totalProductsCount = stockMetrics ? stockMetrics.totalProducts : products.length;
  const totalStockItems = stockMetrics ? stockMetrics.totalStockUnits : 0;
  const totalSaleValue = stockMetrics?.totalSaleValue ?? null;
  const totalCostValue = stockMetrics?.totalCostValue ?? null;
  const isPartialValuation = Boolean(stockMetrics?.isPartialEstimate);

  // Helper to get active period label
  const getPeriodLabel = () => {
    if (dateFilter.type === 'today') return 'Hoje';
    if (dateFilter.type === '7days') return '7 Dias';
    if (dateFilter.type === 'month') return 'Mês Atual';
    if (dateFilter.type === 'custom_day' && dateFilter.customDate) {
      return formatDateOnly(dateFilter.customDate);
    }
    if (dateFilter.type === 'custom_month' && dateFilter.customMonth) {
      return formatMonthYear(dateFilter.customMonth);
    }
    if (
      dateFilter.type === 'custom_range' &&
      dateFilter.customRangeStart &&
      dateFilter.customRangeEnd
    ) {
      return `${formatDateOnly(dateFilter.customRangeStart)} - ${formatDateOnly(
        dateFilter.customRangeEnd
      )}`;
    }
    return 'Tudo';
  };

  const isCustomActive =
    dateFilter.type.startsWith('custom') || dateFilter.type === 'all';

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 font-sans flex flex-col pb-24 transition-colors">
      {/* Top Header */}
      <header className="sticky top-0 z-30 bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 px-4 sm:px-6 py-3 shadow-xs">
        <div className="max-w-7xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-black text-slate-900 dark:text-slate-100 tracking-tight">Dashboard Executivo</h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Relatórios, métricas de vendas e estoque em tempo real</p>
          </div>

          <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
            {/* Standardized Period selector tabs with image-identical Calendar Popover */}
            <DateFilterBar
              currentFilter={dateFilter}
              onFilterChange={(newFilter) => setDateFilter(newFilter)}
              alignPopover="right"
              sales={sales}
            />
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto w-full px-3 sm:px-6 py-4 space-y-4">
        {/* Active Filter Notification Bar */}
        {dateFilter.type !== 'today' && (
          <div className="bg-blue-50/90 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-900/60 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 shadow-2xs">
            <div className="flex items-center gap-2 text-xs font-semibold text-blue-900 dark:text-blue-200">
              <Calendar className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>
                Filtro ativo:{' '}
                <strong className="font-black text-blue-950 dark:text-white">
                  {dateFilter.type === '7days' && 'Últimos 7 Dias'}
                  {dateFilter.type === 'month' &&
                    `Mês Atual (${formatMonthYear(getMonthStr())})`}
                  {dateFilter.type === 'custom_day' &&
                    `Dia Específico: ${formatDateOnly(dateFilter.customDate)}`}
                  {dateFilter.type === 'custom_month' &&
                    `Mês Específico: ${formatMonthYear(dateFilter.customMonth)}`}
                  {dateFilter.type === 'custom_range' &&
                    `Intervalo: ${formatDateOnly(
                      dateFilter.customRangeStart
                    )} até ${formatDateOnly(dateFilter.customRangeEnd)}`}
                  {dateFilter.type === 'all' &&
                    'Todo o Histórico (Sem filtro de data)'}
                </strong>{' '}
                — ({salesCount}{' '}
                {salesCount === 1 ? 'venda localizada' : 'vendas localizadas'})
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsCalendarOpen(true)}
                className="px-2.5 py-1 text-xs font-bold text-blue-700 dark:text-blue-300 bg-blue-100 dark:bg-blue-900/50 hover:bg-blue-200 dark:hover:bg-blue-900 rounded-lg transition-colors cursor-pointer flex items-center gap-1"
              >
                <CalendarDays className="w-3.5 h-3.5" />
                <span>Escolher Outra Data</span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setDateFilter({
                    type: 'today',
                    customDate: getTodayStr(),
                    customMonth: getMonthStr(),
                  })
                }
                className="px-2.5 py-1 text-xs font-bold text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white hover:bg-blue-100/60 dark:hover:bg-slate-800 rounded-lg transition-colors cursor-pointer flex items-center gap-1"
              >
                <X className="w-3.5 h-3.5" />
                <span>Voltar p/ Hoje</span>
              </button>
            </div>
          </div>
        )}
        {/* KPI Cards Grid with High Density Dark Contrast Hero - 2 per line on mobile */}
        <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-2.5 sm:gap-4">
          {/* Card 1: Faturamento Total - matching user visual attachment */}
          <div className="col-span-2 lg:col-span-1 bg-[#15225b] text-white p-5 sm:p-6 rounded-[22px] border border-[#23357d]/50 shadow-xl flex flex-col justify-between min-h-[145px]">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs sm:text-[13px] font-bold uppercase tracking-wider text-[#9db0d8]">
                FATURAMENTO TOTAL
              </span>
            </div>

            <div className="mt-1">
              <span className="text-3xl sm:text-4xl font-black text-white tracking-tight block leading-none">
                {formatCurrency(totalRevenue)}
              </span>
              <div className="text-xs sm:text-[13px] text-[#05df72] font-semibold flex items-center gap-1.5 mt-2.5">
                <TrendingUp className="w-4 h-4 shrink-0 stroke-[2.5]" />
                <span>
                  {salesCount} {salesCount === 1 ? 'venda registrada no período' : 'vendas registradas no período'}
                </span>
              </div>
            </div>
          </div>

          {/* Card 2: Custo das Vendas (CMV) */}
          <div className="bg-white dark:bg-slate-900 p-3.5 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col justify-between">
            <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-1.5 sm:mb-2">
              <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider truncate mr-1">Custo das Vendas</span>
              <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-amber-50 dark:bg-amber-950/60 text-amber-600 dark:text-amber-400 border border-amber-100 dark:border-amber-900/60 flex items-center justify-center shrink-0">
                <Coins className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div>
              <span className="text-lg sm:text-2xl font-black text-slate-800 dark:text-slate-100 tracking-tight block truncate">
                {isAdmin ? formatCurrency(totalCost) : 'Restrito (Admin)'}
              </span>
              <span className="text-[10px] sm:text-xs text-slate-500 dark:text-slate-400 font-medium block mt-0.5 sm:mt-1 truncate">
                {isAdmin && totalRevenue > 0
                  ? `${costPercentage.toFixed(1)}% do faturamento`
                  : 'Custo de mercadorias (CMV)'}
              </span>
            </div>
          </div>

          {/* Card 3: Lucro Estimado (Admin) */}
          <div className="bg-white dark:bg-slate-900 p-3.5 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col justify-between">
            <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-1.5 sm:mb-2">
              <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider truncate mr-1">Lucro Bruto</span>
              <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 text-emerald-600 dark:text-emerald-400 border border-emerald-100 dark:border-emerald-900/60 flex items-center justify-center shrink-0">
                <TrendingUp className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div>
              <span className="text-lg sm:text-2xl font-black text-emerald-700 dark:text-emerald-400 tracking-tight block truncate">
                {isAdmin ? formatCurrency(grossProfit) : 'Restrito (Admin)'}
              </span>
              <span className="text-[10px] sm:text-xs text-slate-500 dark:text-slate-400 font-medium block mt-0.5 sm:mt-1 truncate">
                {isAdmin && totalRevenue > 0
                  ? `Margem: ${profitMargin.toFixed(1)}%`
                  : 'Faturamento líquido - Custo'}
              </span>
            </div>
          </div>

          {/* Card 4: Ticket Médio */}
          <div className="bg-white dark:bg-slate-900 p-3.5 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col justify-between">
            <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-1.5 sm:mb-2">
              <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider truncate mr-1">Ticket Médio</span>
              <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 border border-blue-100 dark:border-blue-900/60 flex items-center justify-center shrink-0">
                <Receipt className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div>
              <span className="text-lg sm:text-2xl font-black text-blue-600 dark:text-blue-400 tracking-tight block truncate">
                {formatCurrency(averageTicket)}
              </span>
              <span className="text-[10px] sm:text-xs text-slate-500 dark:text-slate-400 font-medium block mt-0.5 sm:mt-1 truncate">
                Média por transação concluída
              </span>
            </div>
          </div>

          {/* Card 5: Alerta Estoque Baixo */}
          <div
            id="card-critical-stock-alert"
            onClick={() => setIsLowStockModalOpen(true)}
            className={`p-3.5 sm:p-5 rounded-2xl border shadow-xs flex flex-col justify-between cursor-pointer transition-all active:scale-[0.99] ${
              lowStockProducts.length > 0
                ? 'bg-orange-50/60 dark:bg-orange-950/40 border-orange-200 dark:border-orange-800 hover:border-orange-300 hover:shadow-md'
                : 'bg-white dark:bg-slate-900 border-slate-200 dark:border-slate-800 hover:border-slate-300'
            }`}
          >
            <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mb-1.5 sm:mb-2">
              <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-orange-950 dark:text-orange-200 truncate mr-1">
                Estoque Crítico
              </span>
              <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg bg-orange-100 dark:bg-orange-900/60 text-orange-700 dark:text-orange-300 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              </div>
            </div>
            <div>
              <span className="text-lg sm:text-2xl font-black text-orange-950 dark:text-orange-100 tracking-tight block truncate">
                {lowStockProducts.length}
                {lowStockHasMore ? '+' : ''} {lowStockProducts.length === 1 && !lowStockHasMore ? 'item' : 'itens'}
              </span>
              <span className="text-[10px] sm:text-xs text-orange-800 dark:text-orange-300 font-bold flex items-center gap-1 mt-0.5 sm:mt-1 truncate">
                <span>Repor estoque</span>
                <ArrowUpRight className="w-3.5 h-3.5 shrink-0" />
              </span>
            </div>
          </div>
        </div>

        {/* Detailed Analytics Widgets: Formas de Pagamento, Produtos Mais Vendidos, Categorias & Alertas */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Widget 1: Formas de Pagamento */}
          <div
            id="card-payment-methods-summary"
            className="bg-white dark:bg-slate-900 p-5 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs flex flex-col justify-between"
          >
            <div>
              <div className="flex items-center justify-between mb-1">
                <h3 className="font-extrabold text-slate-900 dark:text-slate-100 text-sm">Formas de Pagamento</h3>
                <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300 bg-slate-100 dark:bg-slate-800 px-2.5 py-0.5 rounded-full border border-slate-200 dark:border-slate-700">
                  {filteredSales.length} {filteredSales.length === 1 ? 'venda' : 'vendas'}
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400 mb-3.5">Distribuição financeira por método</p>

              {/* Written methods list */}
              <div className="space-y-2">
                {paymentMethodsSummary.map((item) => (
                  <div
                    key={item.id}
                    id={`payment-method-row-${item.id}`}
                    className={`p-2.5 rounded-xl border transition-all flex items-center justify-between ${
                      item.total > 0
                        ? 'bg-slate-50/90 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700'
                        : 'bg-white dark:bg-slate-900/50 border-slate-100 dark:border-slate-800 opacity-60'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span
                        className="w-3 h-3 rounded-full shrink-0"
                        style={{ backgroundColor: item.color }}
                      />
                      <div className="min-w-0">
                        <span className="font-bold text-xs text-slate-800 dark:text-slate-200 block truncate">
                          {item.name}
                        </span>
                        <span className="text-[10px] text-slate-500 dark:text-slate-400 block">
                          {item.count} {item.count === 1 ? 'venda' : 'vendas'}
                          {item.percentage > 0 ? ` • ${item.percentage.toFixed(0)}%` : ''}
                        </span>
                      </div>
                    </div>

                    <div className="text-right shrink-0 pl-2">
                      <span
                        className={`text-xs font-black block ${
                          item.total > 0 ? 'text-slate-900 dark:text-slate-100' : 'text-slate-400 dark:text-slate-500'
                        }`}
                      >
                        {formatCurrency(item.total)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Total Footer */}
            <div className="pt-3 mt-4 border-t border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <span className="text-xs font-bold text-slate-600 dark:text-slate-400">Total Recebido</span>
              <span className="text-sm font-black text-slate-900 dark:text-slate-100">{formatCurrency(totalRevenue)}</span>
            </div>
          </div>

          {/* Widget 2: Top Selling Products */}
          <div className="bg-white dark:bg-slate-900 p-5 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <h3 className="font-extrabold text-slate-900 dark:text-slate-100 text-sm truncate">Produtos Mais Vendidos</h3>
                  <Package className="w-4 h-4 text-slate-400 shrink-0" />
                </div>
                <button
                  type="button"
                  id="btn-view-all-sold-products"
                  onClick={() => setIsAllSoldProductsOpen(true)}
                  className="text-xs font-bold text-blue-600 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 hover:underline cursor-pointer shrink-0 transition-colors"
                  title="Ver todos os produtos vendidos"
                >
                  Ver Todos
                </button>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">Volume, custo, lucro e faturamento</p>
            </div>

            <div className="space-y-2 pt-1 flex-1">
              {topProductsData.length === 0 ? (
                <p className="text-xs text-slate-400 py-6 text-center">Nenhum produto vendido no período</p>
              ) : (
                <>
                  {topProductsData.slice(0, 10).map((prod, idx) => (
                    <div
                      key={idx}
                      className="p-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-blue-200 dark:hover:border-blue-700 transition-colors space-y-1.5"
                    >
                      {/* Linha 1: Nome do produto e no final a quantidade (sem o rótulo QTD) */}
                      <div className="flex items-center justify-between gap-3">
                        <span
                          className="font-black text-slate-900 dark:text-white tracking-tight text-xs sm:text-sm truncate min-w-0 flex-1"
                          title={prod.name}
                        >
                          {prod.name}
                        </span>
                        <div className="text-right shrink-0">
                          <span className="font-black text-blue-600 dark:text-blue-400 text-xs sm:text-sm leading-none">
                            {prod.quantity} UN
                          </span>
                        </div>
                      </div>

                      {/* Linha 2: Custo, Lucro e Valor compactos */}
                      <div className="grid grid-cols-3 gap-2 pt-1.5 border-t border-slate-200/80 dark:border-slate-700/70">
                        {/* Custo */}
                        <div className="min-w-0">
                          <span className="text-[8px] sm:text-[9px] uppercase font-bold text-slate-400 dark:text-slate-500 block tracking-wider leading-none mb-0.5">
                            CUSTO
                          </span>
                          <span className="font-extrabold text-slate-800 dark:text-slate-200 text-xs truncate block leading-tight">
                            {isAdmin ? formatCurrency(prod.cost) : '***'}
                          </span>
                        </div>

                        {/* Lucro */}
                        <div className="min-w-0 border-l border-slate-200 dark:border-slate-700/60 pl-2">
                          <span className="text-[8px] sm:text-[9px] uppercase font-bold text-slate-400 dark:text-slate-500 block tracking-wider leading-none mb-0.5">
                            LUCRO
                          </span>
                          <span className="font-extrabold text-emerald-600 dark:text-emerald-400 text-xs truncate block leading-tight">
                            {isAdmin ? formatCurrency(prod.profit) : '***'}
                          </span>
                        </div>

                        {/* Valor */}
                        <div className="min-w-0 border-l border-slate-200 dark:border-slate-700/60 pl-2 text-right">
                          <span className="text-[8px] sm:text-[9px] uppercase font-bold text-slate-400 dark:text-slate-500 block tracking-wider leading-none mb-0.5">
                            VALOR
                          </span>
                          <span className="font-black text-emerald-700 dark:text-emerald-300 text-xs truncate block leading-tight">
                            {formatCurrency(prod.revenue)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}

                  {topProductsData.length > 10 && (
                    <button
                      type="button"
                      onClick={() => setIsAllSoldProductsOpen(true)}
                      className="w-full py-2 text-center text-xs font-bold text-blue-600 dark:text-blue-400 bg-blue-50/60 dark:bg-blue-950/30 hover:bg-blue-100/70 dark:hover:bg-blue-900/50 rounded-xl transition-colors border border-blue-100 dark:border-blue-900/40 cursor-pointer"
                    >
                      Ver todos (+{topProductsData.length - 10} produtos)
                    </button>
                  )}
                </>
              )}
            </div>
          </div>

          {/* Widget 2: Vendas por Categoria (Venda, Custo, Lucro) */}
          <div className="bg-white dark:bg-slate-900 p-5 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs space-y-3 flex flex-col justify-between">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-extrabold text-slate-900 dark:text-slate-100 text-sm flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                  <span>Vendas por Categoria</span>
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">Venda, custo e lucro por categoria</p>
              </div>
              <button
                type="button"
                id="btn-widget-category-sales"
                onClick={() => setIsCategorySalesOpen(true)}
                className="text-xs font-bold text-indigo-600 dark:text-indigo-400 hover:text-indigo-800 dark:hover:text-indigo-300 hover:underline cursor-pointer"
              >
                Ver Todas
              </button>
            </div>

            <div className="space-y-2 pt-1 flex-1">
              {categorySalesPreview.length === 0 ? (
                <p className="text-xs text-slate-400 py-6 text-center">Nenhuma venda por categoria no período</p>
              ) : (
                <>
                  {categorySalesPreview.slice(0, 10).map((cat, idx) => (
                    <div
                      key={idx}
                      onClick={() => setIsCategorySalesOpen(true)}
                      className="p-2.5 bg-slate-50 dark:bg-slate-800/60 rounded-xl border border-slate-200 dark:border-slate-700 hover:border-indigo-200 dark:hover:border-indigo-700 hover:bg-indigo-50/30 dark:hover:bg-indigo-950/30 transition-all cursor-pointer text-xs"
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <span className="font-bold text-slate-900 dark:text-slate-100 truncate max-w-[140px]">
                          {cat.name}
                        </span>
                        <span className="font-black text-blue-600 dark:text-blue-400">
                          {formatCurrency(cat.revenue)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between text-[11px] pt-1 border-t border-slate-200/60 dark:border-slate-700/60">
                        <span className="text-slate-500 dark:text-slate-400">
                          Custo: <strong className="text-slate-700 dark:text-slate-300">{isAdmin ? formatCurrency(cat.cost) : '***'}</strong>
                        </span>
                        <span className="text-emerald-700 dark:text-emerald-400 font-bold">
                          Lucro: {isAdmin ? formatCurrency(cat.profit) : '***'}
                        </span>
                      </div>
                    </div>
                  ))}

                  {categorySalesPreview.length > 10 && (
                    <button
                      type="button"
                      onClick={() => setIsCategorySalesOpen(true)}
                      className="w-full py-2 text-center text-xs font-bold text-indigo-600 dark:text-indigo-400 bg-indigo-50/60 dark:bg-indigo-950/30 hover:bg-indigo-100/70 dark:hover:bg-indigo-900/50 rounded-xl transition-colors border border-indigo-100 dark:border-indigo-900/40 cursor-pointer"
                    >
                      Ver todas (+{categorySalesPreview.length - 10} categorias)
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {/* Seção de Posição de Estoque - Transferida do Controle de Estoque para o final do Dashboard */}
        <div className="bg-white dark:bg-slate-900 p-5 sm:p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-3">
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 border border-blue-200 dark:border-blue-800 flex items-center justify-center shrink-0">
                <Package className="w-5 h-5" />
              </div>
              <div>
                <h3 className="font-extrabold text-slate-900 dark:text-slate-100 text-sm sm:text-base tracking-tight">
                  Posição Geral do Estoque
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Totalização patrimonial de produtos e capital em estoque
                </p>
              </div>
            </div>

            {onNavigateToInventory && (
              <button
                type="button"
                onClick={onNavigateToInventory}
                className="text-xs font-bold text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 flex items-center gap-1 hover:underline cursor-pointer self-start sm:self-auto"
              >
                <span>Acessar Controle de Estoque</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4">
            {/* Card 1: Total de Produtos */}
            <div className="bg-slate-50/70 dark:bg-slate-800/50 p-4 sm:p-5 rounded-xl border border-slate-200 dark:border-slate-700/80 flex items-center justify-between">
              <div>
                <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-1">
                  Total de Produtos
                </span>
                <span className="text-xl sm:text-2xl font-black text-slate-900 dark:text-slate-100 leading-tight block">
                  {totalProductsCount} {totalProductsCount === 1 ? 'item' : 'itens'}
                </span>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 block">
                  {totalStockItems} unidades em estoque físico
                </span>
              </div>
              <div className="w-10 h-10 rounded-xl bg-white dark:bg-slate-700/80 text-blue-600 dark:text-blue-400 border border-slate-200 dark:border-slate-600 flex items-center justify-center shrink-0 shadow-2xs">
                <Package className="w-5 h-5" />
              </div>
            </div>

            {/* Card 2: Valor em Estoque */}
            <div className="bg-slate-50/70 dark:bg-slate-800/50 p-4 sm:p-5 rounded-xl border border-slate-200 dark:border-slate-700/80 flex items-center justify-between">
              <div>
                <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-1">
                  Valor em Estoque
                </span>
                {totalSaleValue !== null ? (
                  <span className="text-xl sm:text-2xl font-black text-blue-600 dark:text-blue-400 leading-tight block">
                    {formatCurrency(totalSaleValue)}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={handleCalculateFullValuation}
                    disabled={isCalculatingValuation}
                    className="mt-1 px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {isCalculatingValuation && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{isCalculatingValuation ? 'Calculando...' : 'Calcular Valor Total'}</span>
                  </button>
                )}
                <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 block">
                  {isPartialValuation ? 'Catálogo grande • cálculo paginado' : 'Valor total a preço de venda'}
                </span>
              </div>
              <div className="w-10 h-10 rounded-xl bg-white dark:bg-slate-700/80 text-emerald-600 dark:text-emerald-400 border border-slate-200 dark:border-slate-600 flex items-center justify-center shrink-0 shadow-2xs">
                <TrendingUp className="w-5 h-5" />
              </div>
            </div>

            {/* Card 3: Custo Total do Estoque */}
            <div className="bg-slate-50/70 dark:bg-slate-800/50 p-4 sm:p-5 rounded-xl border border-slate-200 dark:border-slate-700/80 flex items-center justify-between">
              <div>
                <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block mb-1">
                  Custo Total do Estoque
                </span>
                {!isAdmin ? (
                  <span className="text-xl sm:text-2xl font-black text-slate-800 dark:text-slate-100 leading-tight block">
                    Restrito (Admin)
                  </span>
                ) : totalCostValue !== null ? (
                  <span className="text-xl sm:text-2xl font-black text-slate-800 dark:text-slate-100 leading-tight block">
                    {formatCurrency(totalCostValue)}
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={handleCalculateFullValuation}
                    disabled={isCalculatingValuation}
                    className="mt-1 px-2.5 py-1 bg-slate-800 hover:bg-slate-700 text-white rounded-lg text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {isCalculatingValuation && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    <span>{isCalculatingValuation ? 'Calculando...' : 'Calcular Custo Total'}</span>
                  </button>
                )}
                <span className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 block">
                  {isAdmin ? 'Custo de aquisição investido' : 'Visível apenas para Administrador'}
                </span>
              </div>
              <div className="w-10 h-10 rounded-xl bg-white dark:bg-slate-700/80 text-amber-600 dark:text-amber-400 border border-slate-200 dark:border-slate-600 flex items-center justify-center shrink-0 shadow-2xs">
                <Coins className="w-5 h-5" />
              </div>
            </div>
          </div>
        </div>
      </main>

      {/* Date & Period Selection Modal */}
      <DateFilterModal
        isOpen={isCalendarOpen}
        onClose={() => setIsCalendarOpen(false)}
        onApply={(newFilter) => setDateFilter(newFilter)}
        currentFilter={dateFilter}
        sales={sales}
      />

      {/* Category Sales Breakdown Modal */}
      <CategorySalesModal
        isOpen={isCategorySalesOpen}
        onClose={() => setIsCategorySalesOpen(false)}
        sales={filteredSales}
        allSales={sales}
        products={products}
        periodLabel={getPeriodLabel()}
        isAdmin={isAdmin}
        currentFilter={dateFilter}
        onFilterChange={(newFilter) => setDateFilter(newFilter)}
      />

      {/* All Sold Products Modal */}
      <AllSoldProductsModal
        isOpen={isAllSoldProductsOpen}
        onClose={() => setIsAllSoldProductsOpen(false)}
        sales={filteredSales}
        allSales={sales}
        products={products}
        periodLabel={getPeriodLabel()}
        isAdmin={isAdmin}
        currentFilter={dateFilter}
        onFilterChange={(newFilter) => setDateFilter(newFilter)}
      />

      {/* Dedicated Low Stock / Critical Stock Products Modal */}
      <LowStockProductsModal
        isOpen={isLowStockModalOpen}
        onClose={() => setIsLowStockModalOpen(false)}
        products={lowStockProducts}
        onOpenFullInventory={onNavigateToInventory}
      />
    </div>
  );
};
