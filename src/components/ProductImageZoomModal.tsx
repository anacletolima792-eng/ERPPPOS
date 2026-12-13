import React, { useEffect } from 'react';
import { Product } from '../types';
import { LazyProductImage } from './LazyProductImage';
import { hasProductImage } from '../services/imageStorageService';

interface ProductImageZoomModalProps {
  isOpen: boolean;
  onClose: () => void;
  imageUrl?: string;
  product?: Partial<Product> | null;
  productName?: string;
  productCode?: string;
  productPrice?: number;
  productStock?: number;
  productUnit?: string;
  categoryName?: string;
  onAddToCart?: () => void;
}

export const ProductImageZoomModal: React.FC<ProductImageZoomModalProps> = ({
  isOpen,
  onClose,
  imageUrl,
  product,
  productName = 'Foto do Produto',
}) => {
  // Fecha com a tecla ESC
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  const hasValidProductImg = hasProductImage(product);
  if (!isOpen || (!imageUrl && !hasValidProductImg)) return null;

  return (
    <div
      id="product-image-zoom-overlay"
      className="fixed inset-0 z-60 flex items-center justify-center bg-black/70 backdrop-blur-xs p-4 select-none cursor-pointer transition-opacity animate-in fade-in duration-150"
      onClick={onClose}
      title="Clique em qualquer lugar para fechar"
    >
      {/* Carrega versão principal (400x400 WebP) sob demanda ao abrir detalhes/ampliação */}
      <div
        className="relative flex items-center justify-center cursor-pointer animate-in zoom-in-95 duration-150"
        onClick={onClose}
      >
        {imageUrl ? (
          <img
            src={imageUrl}
            alt={productName || product?.name || 'Produto'}
            referrerPolicy="no-referrer"
            className="max-h-[400px] max-w-[320px] sm:max-w-[400px] w-auto h-auto object-contain rounded-2xl shadow-2xl ring-1 ring-white/15 drop-shadow-2xl bg-slate-900/40"
            draggable={false}
          />
        ) : product ? (
          <LazyProductImage
            product={product}
            variant="principal"
            eager={true}
            alt={productName || product.name || 'Produto'}
            wrapperClassName="flex items-center justify-center min-w-[200px] min-h-[200px]"
            className="max-h-[400px] max-w-[320px] sm:max-w-[400px] w-auto h-auto object-contain rounded-2xl shadow-2xl ring-1 ring-white/15 drop-shadow-2xl bg-slate-900/40"
            iconClassName="w-16 h-16 text-slate-300"
            draggable={false}
          />
        ) : null}
      </div>
    </div>
  );
};
