import React, { useState, useEffect } from 'react';
import { NavTab, Category, Customer, Sale } from './types';
import { BottomNav } from './components/BottomNav';
import { PDVPage } from './pages/PDVPage';
import { DashboardPage } from './pages/DashboardPage';
import { InventoryPage } from './pages/InventoryPage';
import { SalesHistoryPage } from './pages/SalesHistoryPage';
import { MorePage } from './pages/MorePage';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { CartProvider } from './hooks/useCart';
import { ThemeProvider } from './hooks/useTheme';
import { PrintReceiptView } from './components/PrintReceiptView';
import { AuthScreen } from './components/AuthScreen';
import {
  subscribeCategories,
  subscribeCustomers,
  subscribeSales,
  getStoredCategories,
  getStoredCustomers,
  getStoredSales,
} from './services/firestoreService';

const MainApp: React.FC = () => {
  const { isAdmin, companyId, availableUsers } = useAuth();
  const [activeTab, setActiveTab] = useState<NavTab>('pdv');
  const [categories, setCategories] = useState<Category[]>(() => getStoredCategories());
  const [customers, setCustomers] = useState<Customer[]>(() => getStoredCustomers());
  const [sales, setSales] = useState<Sale[]>(() => getStoredSales());
  const [loading, setLoading] = useState(false);

  // Se o operador logado for vendedor/não-admin, permite estritamente as abas PDV, Estoque e Vendas
  useEffect(() => {
    if (!isAdmin && activeTab !== 'pdv' && activeTab !== 'inventory' && activeTab !== 'sales') {
      setActiveTab('pdv');
    }
  }, [isAdmin, activeTab]);

  // Set up bounded real-time listeners (products use on-demand cursor pagination per view; users come from AuthProvider)
  useEffect(() => {
    if (!companyId) return;

    // Refresh state synchronously with newly scoped store
    setCategories(getStoredCategories());
    setCustomers(getStoredCustomers());
    setSales(getStoredSales());

    let unsubscribeCategories = () => {};
    let unsubscribeCustomers = () => {};
    let unsubscribeSales = () => {};

    const timer = setTimeout(() => {
      setLoading(false);
    }, 600);

    try {
      unsubscribeCategories = subscribeCategories((data) => {
        setCategories(data);
        setLoading(false);
      });

      unsubscribeCustomers = subscribeCustomers((data) => {
        setCustomers(data);
      });

      unsubscribeSales = subscribeSales((data) => {
        setSales(data);
      });
    } catch (err) {
      console.error('Erro na inicialização dos listeners:', err);
      setLoading(false);
    }

    return () => {
      clearTimeout(timer);
      unsubscribeCategories();
      unsubscribeCustomers();
      unsubscribeSales();
    };
  }, [companyId]);

  return (
    <div className="min-h-screen bg-slate-100 dark:bg-slate-950 flex flex-col font-sans text-slate-900 dark:text-slate-100 select-none transition-colors">
      {/* Current Active View */}
      {isAdmin && (activeTab === 'dashboard' || (activeTab as string) === 'home') && (
        <DashboardPage
          sales={sales}
          onNavigateToInventory={() => setActiveTab('inventory')}
        />
      )}

      {activeTab === 'pdv' && (
        <PDVPage
          categories={categories}
        />
      )}

      {activeTab === 'inventory' && (
        <InventoryPage
          categories={categories}
        />
      )}

      {activeTab === 'sales' && (
        <SalesHistoryPage
          sales={sales}
          loading={loading}
          onNavigateToPDV={() => setActiveTab('pdv')}
        />
      )}

      {isAdmin && activeTab === 'more' && (
        <MorePage
          customers={customers}
          categories={categories}
          users={availableUsers}
        />
      )}

      {/* Persistent Bottom Navigation matching reference layout */}
      <BottomNav activeTab={activeTab} onTabChange={setActiveTab} />
    </div>
  );
};

const AppContent: React.FC = () => {
  const { isAuthenticated, loading } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-100 dark:bg-slate-950 flex flex-col items-center justify-center gap-4 text-slate-800 dark:text-slate-200">
        <div className="w-12 h-12 border-4 border-blue-600 border-t-transparent rounded-full animate-spin" />
        <span className="text-sm font-bold tracking-wide animate-pulse">Carregando ambiente seguro da empresa...</span>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <AuthScreen />;
  }

  return <MainApp />;
};

export function App() {
  const [printSaleId, setPrintSaleId] = useState<string | null>(() => {
    if (typeof window !== 'undefined') {
      try {
        const urlParams = new URLSearchParams(window.location.search);
        return urlParams.get('printSale');
      } catch {}
    }
    return null;
  });

  if (printSaleId) {
    return (
      <PrintReceiptView
        saleId={printSaleId}
        onClose={() => {
          try {
            if (window.history && window.history.replaceState) {
              window.history.replaceState(null, '', window.location.pathname);
            }
          } catch {}
          setPrintSaleId(null);
        }}
      />
    );
  }

  return (
    <ThemeProvider>
      <AuthProvider>
        <CartProvider>
          <AppContent />
        </CartProvider>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
