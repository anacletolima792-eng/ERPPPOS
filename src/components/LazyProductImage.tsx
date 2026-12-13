import React, { useEffect, useRef, useState } from 'react';
import { Package } from 'lucide-react';
import { Product } from '../types';
import {
  getCachedStorageUrlSync,
  resolveStorageImageUrl,
  hasProductImage,
} from '../services/imageStorageService';

export interface LazyProductImageProps {
  product: Partial<
    Pick<Product, 'id' | 'name' | 'thumbnailStoragePath' | 'imageStoragePath' | 'imageUpdatedAt' | 'imageUrl'>
  >;
  variant?: 'thumb' | 'principal';
  /** Se true, ignora IntersectionObserver (ex: modais já abertos sob demanda) */
  eager?: boolean;
  rootMargin?: string;
  alt?: string;
  className?: string;
  wrapperClassName?: string;
  iconClassName?: string;
  fallbackIcon?: React.ReactNode;
  draggable?: boolean;
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
}

export const LazyProductImage: React.FC<LazyProductImageProps> = ({
  product,
  variant = 'thumb',
  eager = false,
  rootMargin = '180px',
  alt,
  className = 'w-full h-full object-cover',
  wrapperClassName = 'w-full h-full flex items-center justify-center',
  iconClassName = 'w-5 h-5 text-slate-400 dark:text-slate-500 stroke-[1.5]',
  fallbackIcon,
  draggable = false,
  onClick,
}) => {
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const imageExists = hasProductImage(product);

  // Seleciona caminho apropriado para a variante (Estoque/PDV -> thumb; Detalhes/Zoom/Edição -> principal)
  const primaryStoragePath =
    variant === 'thumb'
      ? product.thumbnailStoragePath || product.imageStoragePath || ''
      : product.imageStoragePath || product.thumbnailStoragePath || '';

  const fallbackLegacyUrl = (product.imageUrl || '').trim();
  const cacheVersion = product.imageUpdatedAt;

  // Tenta resolver sincronamente se já estiver no cache em memória/sessão
  const initialSyncUrl = primaryStoragePath
    ? getCachedStorageUrlSync(primaryStoragePath, cacheVersion)
    : fallbackLegacyUrl || null;

  const [inView, setInView] = useState<boolean>(eager || Boolean(initialSyncUrl));
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(initialSyncUrl);
  const [isLoadingUrl, setIsLoadingUrl] = useState<boolean>(false);
  const [hasError, setHasError] = useState<boolean>(false);

  // Reset limpo caso o item reciclado (ou atualizado) troque de caminho/versão
  useEffect(() => {
    setHasError(false);
    const cached = primaryStoragePath
      ? getCachedStorageUrlSync(primaryStoragePath, cacheVersion)
      : fallbackLegacyUrl || null;
    setResolvedUrl(cached);
    if (eager || cached) {
      setInView(true);
    }
  }, [primaryStoragePath, fallbackLegacyUrl, cacheVersion, eager]);

  // Lazy Loading via IntersectionObserver
  useEffect(() => {
    if (!imageExists || eager || inView) return;
    const el = wrapperRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      setInView(true);
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting || entry.intersectionRatio > 0) {
            setInView(true);
            observer.disconnect();
            break;
          }
        }
      },
      { rootMargin }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [imageExists, eager, inView, rootMargin]);

  // Busca URL autenticada do Storage somente quando visível e fora do cache
  useEffect(() => {
    if (!imageExists || !inView) return;
    if (!primaryStoragePath) {
      setResolvedUrl(fallbackLegacyUrl || null);
      return;
    }

    const cached = getCachedStorageUrlSync(primaryStoragePath, cacheVersion);
    if (cached) {
      setResolvedUrl(cached);
      return;
    }

    let cancelled = false;
    setIsLoadingUrl(true);

    resolveStorageImageUrl(primaryStoragePath, cacheVersion)
      .then((url) => {
        if (!cancelled) {
          setResolvedUrl(url);
          setHasError(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          if (fallbackLegacyUrl) {
            setResolvedUrl(fallbackLegacyUrl);
          } else {
            setHasError(true);
          }
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingUrl(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [imageExists, inView, primaryStoragePath, fallbackLegacyUrl, cacheVersion]);

  const defaultIcon = fallbackIcon || <Package className={iconClassName} />;

  return (
    <div ref={wrapperRef} className={wrapperClassName} onClick={onClick}>
      {!imageExists || hasError ? (
        defaultIcon
      ) : resolvedUrl ? (
        <img
          src={resolvedUrl}
          alt={alt || product.name || 'Produto'}
          loading={eager ? 'eager' : 'lazy'}
          decoding="async"
          referrerPolicy="no-referrer"
          draggable={draggable}
          className={className}
          onError={() => {
            // Se falhar imagem do Storage mas existir fallback legado válido, tenta uma vez
            if (primaryStoragePath && fallbackLegacyUrl && resolvedUrl !== fallbackLegacyUrl) {
              setResolvedUrl(fallbackLegacyUrl);
            } else {
              setHasError(true);
            }
          }}
        />
      ) : isLoadingUrl || inView ? (
        <div className="w-full h-full bg-slate-200/70 dark:bg-slate-700/60 animate-pulse" />
      ) : (
        defaultIcon
      )}
    </div>
  );
};
