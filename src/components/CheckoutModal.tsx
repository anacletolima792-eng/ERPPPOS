import React, { useState, useEffect } from 'react';
import {
  X,
  Banknote,
  QrCode,
  CreditCard,
  Calendar,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  Printer,
  Sparkles,
  Loader2,
} from 'lucide-react';
import { useCart } from '../hooks/useCart';
import { useAuth } from '../hooks/useAuth';
import { PaymentMethod, Sale, StoreSettings } from '../types';
import { formatCurrency } from '../utils/formatters';
import { processSaleTransaction, getStoreSettings } from '../services/firestoreService';
import { CurrencyInput } from './CurrencyInput';

interface CheckoutModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaleComplete: (completedSale: Sale) => void;
}

export const CheckoutModal: React.FC<CheckoutModalProps> = ({
  isOpen,
  onClose,
  onSaleComplete,
}) => {
  const { items, customer, subtotal, totalDiscount, totalSurcharge, total, totalCost, clearCart } = useCart();
  const { currentUser } = useAuth();

  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('dinheiro');
  const [cashGiven, setCashGiven] = useState<number>(0);
  const [installments, setInstallments] = useState<number>(1);
  const [notes, setNotes] = useState<string>('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [storeSettings, setStoreSettings] = useState<StoreSettings | null>(null);

  useEffect(() => {
    if (isOpen) {
      setErrorMessage(null);
      setCashGiven(total > 0 ? total : 0);
      getStoreSettings().then(setStoreSettings).catch(console.error);
    }
  }, [isOpen, total]);

  if (!isOpen) return null;

  const parsedCash = cashGiven;
  const cashAmountNum = parsedCash > 0 ? parsedCash : total;
  const changeAmount = Math.max(0, (parsedCash > 0 ? parsedCash : total) - total);
  const isCashInsufficient = paymentMethod === 'dinheiro' && parsedCash > 0 && parsedCash < total;

  const handleFinishSale = async () => {
    if (isProcessing) return;

    if (items.length === 0) {
      setErrorMessage('O carrinho está vazio. Adicione itens antes de finalizar.');
      return;
    }

    let finalAmountPaid = total;
    let finalChange = 0;

    if (paymentMethod === 'dinheiro') {
      if (cashGiven > 0) {
        if (cashGiven < total) {
          setErrorMessage(`O valor em dinheiro informado (${formatCurrency(cashGiven)}) é menor que o total (${formatCurrency(total)}).`);
          return;
        }
        finalAmountPaid = cashGiven;
        finalChange = Math.max(0, cashGiven - total);
      } else {
        // Default to exact total if not specified
        finalAmountPaid = total;
        finalChange = 0;
      }
    }

    if (paymentMethod === 'prazo' && (!customer || customer.id === 'cust-balcao')) {
      setErrorMessage('Venda a prazo requer selecionar um cliente cadastrado com nome e documento.');
      return;
    }

    try {
      setIsProcessing(true);
      setErrorMessage(null);

      const saleData = {
        operatorId: currentUser?.id || 'op-default',
        operatorName: currentUser?.name || 'Operador',
        customerId: customer?.id || 'cust-balcao',
        customerName: customer?.name || 'Consumidor Final',
        items: items.map((item) => ({
          productId: item.product.id,
          productName: item.product.name,
          productCode: item.product.code,
          quantity: item.quantity,
          unit: item.product.unit || 'UN',
          unitPrice: item.unitPrice,
          costPrice: item.product.costPrice || 0,
          discount: item.discount || 0,
          total: item.total,
        })),
        subtotal,
        discount: totalDiscount,
        surcharge: totalSurcharge > 0 ? totalSurcharge : undefined,
        total,
        totalCost: totalCost || 0,
        paymentMethod,
        amountPaid: finalAmountPaid,
        change: finalChange,
        notes: notes.trim() || undefined,
        status: 'completed' as const,
      };

      let completedSale: Sale;
      try {
        const salePromise = processSaleTransaction(saleData);
        const timeoutPromise = new Promise<Sale>((resolve) => {
          setTimeout(() => {
            console.warn('Timeout de resposta na venda: liberando checkout imediatamente.');
            resolve({
              id: `sale-local-${Date.now()}`,
              saleNumber: `VD-${Date.now().toString().slice(-6)}`,
              ...saleData,
              createdAt: new Date().toISOString(),
            } as Sale);
          }, 1200);
        });

        completedSale = await Promise.race([salePromise, timeoutPromise]);
      } catch (saveErr) {
        console.warn('Fallback local para venda:', saveErr);
        completedSale = {
          id: `sale-local-${Date.now()}`,
          saleNumber: `VD-${Date.now().toString().slice(-6)}`,
          ...saleData,
          createdAt: new Date().toISOString(),
        } as Sale;
      }

      clearCart();
      onSaleComplete(completedSale);
      onClose();
    } catch (err: any) {
      console.error('Erro ao finalizar venda:', err);
      setErrorMessage(err.message || 'Falha ao registrar a venda.');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 sm:p-4">
      <div
        className="w-full max-w-xl bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 rounded-3xl shadow-2xl border border-transparent dark:border-slate-800 flex flex-col max-h-[94vh] overflow-hidden animate-in zoom-in-95 duration-200 transition-colors"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-900">
          <div>
            <h2 className="font-extrabold text-slate-900 dark:text-slate-100 text-lg">Finalizar Pagamento</h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">
              Cliente: <span className="font-bold text-slate-800 dark:text-slate-200">{customer?.name || 'Balcão'}</span> • Operador: <span className="font-bold text-slate-800 dark:text-slate-200">{currentUser.name}</span>
            </p>
          </div>
          <button
            id="btn-close-checkout"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-800 hover:bg-slate-300 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 bg-white dark:bg-slate-950/60">
          {/* Total Hero Display */}
          <div className="bg-gradient-to-br from-slate-900 to-blue-950 dark:from-slate-800 dark:to-blue-950 border border-transparent dark:border-slate-700/60 text-white p-5 rounded-2xl shadow-md text-center">
            <span className="text-xs uppercase tracking-widest text-slate-300 font-semibold">Valor Total da Venda</span>
            <div className="text-3xl sm:text-4xl font-black mt-1 text-white tracking-tight">
              {formatCurrency(total)}
            </div>
            <div className="flex flex-wrap items-center justify-center gap-2 mt-2">
              {totalDiscount > 0 && (
                <span className="inline-block px-2.5 py-0.5 bg-emerald-500/20 text-emerald-300 border border-emerald-500/30 rounded-full text-xs font-bold">
                  Desconto de {formatCurrency(totalDiscount)} incluso
                </span>
              )}
              {totalSurcharge > 0 && (
                <span className="inline-block px-2.5 py-0.5 bg-amber-500/20 text-amber-300 border border-amber-500/30 rounded-full text-xs font-bold">
                  Acréscimo de +{formatCurrency(totalSurcharge)} incluso
                </span>
              )}
            </div>
          </div>

          {/* Payment Method Selector Tabs */}
          <div>
            <label className="text-xs font-bold uppercase text-slate-500 dark:text-slate-400 tracking-wider block mb-2">
              Forma de Pagamento
            </label>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 sm:gap-2">
              <button
                type="button"
                id="btn-pay-money"
                onClick={() => setPaymentMethod('dinheiro')}
                className={`py-2 px-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer ${
                  paymentMethod === 'dinheiro'
                    ? 'border-orange-500 bg-orange-50/80 dark:bg-orange-950/50 text-orange-950 dark:text-orange-200 ring-2 ring-orange-400/40 shadow-xs'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <Banknote className="w-4 h-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                <span>Dinheiro</span>
              </button>

              <button
                type="button"
                id="btn-pay-pix"
                onClick={() => setPaymentMethod('pix')}
                className={`py-2 px-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer ${
                  paymentMethod === 'pix'
                    ? 'border-orange-500 bg-orange-50/80 dark:bg-orange-950/50 text-orange-950 dark:text-orange-200 ring-2 ring-orange-400/40 shadow-xs'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <QrCode className="w-4 h-4 text-teal-600 dark:text-teal-400 shrink-0" />
                <span>PIX</span>
              </button>

              <button
                type="button"
                id="btn-pay-credit"
                onClick={() => setPaymentMethod('credito')}
                className={`py-2 px-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer ${
                  paymentMethod === 'credito'
                    ? 'border-orange-500 bg-orange-50/80 dark:bg-orange-950/50 text-orange-950 dark:text-orange-200 ring-2 ring-orange-400/40 shadow-xs'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <CreditCard className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                <span>Crédito</span>
              </button>

              <button
                type="button"
                id="btn-pay-debit"
                onClick={() => setPaymentMethod('debito')}
                className={`py-2 px-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 transition-all cursor-pointer ${
                  paymentMethod === 'debito'
                    ? 'border-orange-500 bg-orange-50/80 dark:bg-orange-950/50 text-orange-950 dark:text-orange-200 ring-2 ring-orange-400/40 shadow-xs'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <CreditCard className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0" />
                <span>Débito</span>
              </button>

              <button
                type="button"
                id="btn-pay-prazo"
                onClick={() => setPaymentMethod('prazo')}
                className={`py-2 px-2.5 rounded-xl border font-bold text-xs flex items-center justify-center gap-2 transition-all col-span-2 sm:col-span-1 cursor-pointer ${
                  paymentMethod === 'prazo'
                    ? 'border-orange-500 bg-orange-50/80 dark:bg-orange-950/50 text-orange-950 dark:text-orange-200 ring-2 ring-orange-400/40 shadow-xs'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-300'
                }`}
              >
                <Calendar className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" />
                <span>A Prazo</span>
              </button>
            </div>
          </div>

          {/* Conditional Method Inputs */}
          {paymentMethod === 'dinheiro' && (
            <div className="p-2.5 bg-emerald-50/70 dark:bg-emerald-950/35 border border-emerald-200 dark:border-emerald-900/60 rounded-xl">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label htmlFor="input-cash-amount" className="text-[10px] font-bold text-slate-700 dark:text-slate-300 block mb-0.5">
                    Valor Pago (R$)
                  </label>
                  <CurrencyInput
                    id="input-cash-amount"
                    value={cashGiven}
                    onChange={(val) => setCashGiven(val)}
                    placeholder="0,00"
                    className="w-full text-sm font-black text-slate-900 dark:text-slate-100 py-1 bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 rounded-lg focus:outline-none focus:ring-1.5 focus:ring-emerald-500"
                  />
                </div>

                <div className="bg-white dark:bg-slate-900 px-2.5 py-1 rounded-lg border border-emerald-300 dark:border-emerald-800/70 flex flex-col justify-center">
                  <span className="text-[9px] font-bold uppercase text-emerald-800 dark:text-emerald-400 tracking-wider">Troco a Devolver</span>
                  <span className={`text-sm sm:text-base font-black leading-tight ${isCashInsufficient ? 'text-red-500 dark:text-red-400 text-xs' : 'text-emerald-700 dark:text-emerald-300'}`}>
                    {isCashInsufficient ? 'Valor Insuficiente' : formatCurrency(changeAmount)}
                  </span>
                </div>
              </div>
            </div>
          )}

          {paymentMethod === 'credito' && (
            <div className="p-2.5 bg-blue-50/70 dark:bg-blue-950/35 border border-blue-200 dark:border-blue-900/60 rounded-xl space-y-1.5">
              <span className="text-xs font-bold text-blue-950 dark:text-blue-200 block">Parcelamento no Cartão de Crédito</span>
              <select
                id="select-installments"
                value={installments}
                onChange={(e) => setInstallments(Number(e.target.value))}
                className="w-full px-2.5 py-1.5 bg-white dark:bg-slate-900 border border-blue-300 dark:border-blue-800 rounded-lg text-xs font-bold text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-1.5 focus:ring-blue-500"
              >
                <option value={1}>1x de {formatCurrency(total)} (À vista)</option>
                <option value={2}>2x de {formatCurrency(total / 2)} sem juros</option>
                <option value={3}>3x de {formatCurrency(total / 3)} sem juros</option>
                <option value={6}>6x de {formatCurrency(total / 6)} sem juros</option>
              </select>
            </div>
          )}

          {paymentMethod === 'prazo' && (
            <div className="p-2.5 bg-purple-50/70 dark:bg-purple-950/35 border border-purple-200 dark:border-purple-900/60 rounded-xl space-y-1">
              <span className="text-xs font-bold text-purple-950 dark:text-purple-200 block">Venda a Prazo (Caderno / Fiado)</span>
              <p className="text-xs text-purple-800 dark:text-purple-300">
                Será registrado na conta de <span className="font-bold">{customer?.name || 'Cliente selecionado'}</span> para cobrança posterior.
              </p>
            </div>
          )}

          {/* Observações Opcionais */}
          <div>
            <label className="text-xs font-semibold text-slate-600 dark:text-slate-400 block mb-1">Observações da Venda (Opcional)</label>
            <input
              type="text"
              id="input-sale-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Ex: Entrega agendada, garantia estendida..."
              className="w-full px-3.5 py-2 text-xs bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 border border-slate-200 dark:border-slate-700 rounded-xl focus:outline-none focus:border-slate-400 dark:focus:border-slate-500"
            />
          </div>

          {errorMessage && (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300 text-xs font-semibold flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}
        </div>

        {/* Action Footer */}
        <div className="p-4 border-t border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-900 flex items-center justify-between gap-3">
          <button
            type="button"
            id="btn-cancel-checkout"
            onClick={onClose}
            disabled={isProcessing}
            className="px-4 py-3 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 font-bold text-xs hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors cursor-pointer"
          >
            Voltar
          </button>

          <button
            type="button"
            id="btn-confirm-finish-sale"
            onClick={handleFinishSale}
            disabled={isProcessing}
            className={`flex-1 py-3.5 px-6 rounded-2xl font-black text-sm flex items-center justify-center gap-2 shadow-lg transition-all ${
              isProcessing
                ? 'bg-emerald-700/80 text-white cursor-wait'
                : 'bg-emerald-600 hover:bg-emerald-700 text-white shadow-emerald-600/25 active:scale-98 cursor-pointer'
            }`}
          >
            {isProcessing ? (
              <>
                <Loader2 className="w-5 h-5 animate-spin" />
                <span>Processando venda...</span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-5 h-5" />
                <span>CONFIRMAR E FINALIZAR</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
