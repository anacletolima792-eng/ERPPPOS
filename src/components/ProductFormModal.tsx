import React, { useState, useEffect } from 'react';
import {
  X,
  Package,
  Save,
  Trash2,
  AlertCircle,
  Barcode,
  ScanLine,
  Sparkles,
  Check,
  ZoomIn,
  Plus,
  Tag,
  ArrowUpDown,
  PackagePlus,
  PackageMinus,
  ArrowRight,
} from 'lucide-react';
import { Product, Category } from '../types';
import {
  createProduct,
  updateProduct,
  deleteProduct,
  createCategory,
  generateNewProductId,
  getTenantId,
  isStoragePathReferencedElsewhere,
} from '../services/firestoreService';
import {
  processProductImage,
  ProcessedProductImages,
  formatBytesCompact,
} from '../utils/imageProcessor';
import {
  uploadProductImages,
  deleteStorageFilesIfUnused,
  hasProductImage,
} from '../services/imageStorageService';
import { LazyProductImage } from './LazyProductImage';
import { CameraBarcodeScannerModal } from './CameraBarcodeScannerModal';
import { CameraCaptureModal } from './CameraCaptureModal';
import { ConfirmModal } from './ConfirmModal';
import { CurrencyInput } from './CurrencyInput';
import { QuantityStepper } from './QuantityStepper';
import { ProductImageZoomModal } from './ProductImageZoomModal';
import { parseCurrencyToNumber, formatCurrency, formatTitleCase } from '../utils/formatters';
import {
  Camera,
  Upload,
} from 'lucide-react';
import { useAuth } from '../hooks/useAuth';

interface ProductFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  productToEdit?: Product | null;
  categories: Category[];
  onSuccess?: () => void;
}

export const ProductFormModal: React.FC<ProductFormModalProps> = ({
  isOpen,
  onClose,
  productToEdit,
  categories,
  onSuccess,
}) => {
  const { isAdmin, companyId } = useAuth();
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [barcode, setBarcode] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [price, setPrice] = useState<number | string>(0);
  const [costPrice, setCostPrice] = useState<number | string>(0);
  const [stock, setStock] = useState('1');
  const [minStock, setMinStock] = useState('0');
  const [unit, setUnit] = useState('UN');
  const [imageUrl, setImageUrl] = useState('');
  const [pendingProcessedImages, setPendingProcessedImages] = useState<{
    processed: ProcessedProductImages;
    previewUrl: string;
  } | null>(null);
  const [removeExistingImage, setRemoveExistingImage] = useState(false);
  const [isProcessingImage, setIsProcessingImage] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isCameraScannerOpen, setIsCameraScannerOpen] = useState(false);
  const [scanSuccessFeedback, setScanSuccessFeedback] = useState(false);
  const [isConfirmDeleteOpen, setIsConfirmDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isPreviewZoomOpen, setIsPreviewZoomOpen] = useState(false);
  const [isPhotoCameraOpen, setIsPhotoCameraOpen] = useState(false);

  // Quick category creation state
  const [localCategories, setLocalCategories] = useState<Category[]>(categories);
  const [isQuickAddCategory, setIsQuickAddCategory] = useState(false);
  const [quickCategoryName, setQuickCategoryName] = useState('');
  const [quickCategoryColor, setQuickCategoryColor] = useState('#0ea5e9');
  const [isSavingCategory, setIsSavingCategory] = useState(false);
  const [quickCategoryError, setQuickCategoryError] = useState<string | null>(null);

  // Stock movement state
  const [isStockMovementOpen, setIsStockMovementOpen] = useState(false);
  const [stockMovementType, setStockMovementType] = useState<'add' | 'remove'>('add');
  const [stockMovementQty, setStockMovementQty] = useState<number>(1);

  useEffect(() => {
    setLocalCategories(categories);
  }, [categories]);

  const CATEGORY_COLORS = [
    '#0ea5e9', // Azul
    '#f97316', // Laranja
    '#10b981', // Verde
    '#8b5cf6', // Roxo
    '#eab308', // Amarelo
    '#ef4444', // Vermelho
    '#64748b', // Cinza
  ];

  const handleSaveQuickCategory = async () => {
    const trimmed = quickCategoryName.trim();
    if (!trimmed) {
      setQuickCategoryError('Informe o nome da categoria.');
      return;
    }
    try {
      setIsSavingCategory(true);
      setQuickCategoryError(null);
      const newId = await createCategory({
        name: trimmed,
        color: quickCategoryColor,
      });
      const newCat: Category = {
        id: newId,
        name: trimmed,
        color: quickCategoryColor,
      };
      setLocalCategories((prev) => {
        if (prev.some((c) => c.id === newId)) return prev;
        return [...prev, newCat];
      });
      setCategoryId(newId);
      setQuickCategoryName('');
      setIsQuickAddCategory(false);
    } catch (err: any) {
      console.error('Erro ao criar categoria:', err);
      setQuickCategoryError(err?.message || 'Falha ao criar categoria.');
    } finally {
      setIsSavingCategory(false);
    }
  };

  // Limpa preview blob URL ao trocar ou desmontar
  useEffect(() => {
    return () => {
      if (pendingProcessedImages?.previewUrl) {
        URL.revokeObjectURL(pendingProcessedImages.previewUrl);
      }
    };
  }, [pendingProcessedImages]);

  const applyProcessedPhoto = async (source: File | Blob | string) => {
    try {
      setIsProcessingImage(true);
      setError(null);
      const processed = await processProductImage(source);
      const previewUrl = URL.createObjectURL(processed.principalBlob);
      setPendingProcessedImages((prev) => {
        if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
        return { processed, previewUrl };
      });
      setRemoveExistingImage(false);
      setImageUrl('');
    } catch (err: any) {
      console.error('Erro ao processar imagem:', err);
      setError(err?.message || 'Não foi possível processar a imagem selecionada.');
    } finally {
      setIsProcessingImage(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await applyProcessedPhoto(file);
  };

  useEffect(() => {
    if (!isOpen) return;

    setPendingProcessedImages((prev) => {
      if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
    setRemoveExistingImage(false);

    if (productToEdit) {
      setName(formatTitleCase(productToEdit.name));
      setCode(productToEdit.code);
      setBarcode(productToEdit.barcode || '');
      setCategoryId(productToEdit.categoryId || '');
      setPrice(productToEdit.price);
      setCostPrice(productToEdit.costPrice || 0);
      setStock(productToEdit.stock !== undefined && productToEdit.stock !== null ? productToEdit.stock.toString() : '1');
      setMinStock(productToEdit.minStock !== undefined && productToEdit.minStock !== null ? productToEdit.minStock.toString() : '0');
      setUnit(productToEdit.unit || 'UN');
      setImageUrl(
        productToEdit.imageUrl && !productToEdit.imageUrl.startsWith('data:')
          ? productToEdit.imageUrl
          : ''
      );
    } else {
      setName('');
      setCode(`#${Math.floor(10000 + Math.random() * 90000)}`);
      setBarcode(`789${Math.floor(1000000000 + Math.random() * 9000000000)}`);
      setCategoryId(categories[0]?.id || '');
      setPrice(0);
      setCostPrice(0);
      setStock('1');
      setMinStock('0');
      setUnit('UN');
      setImageUrl('');
    }
    setIsQuickAddCategory(false);
    setQuickCategoryName('');
    setQuickCategoryError(null);
    setIsStockMovementOpen(false);
    setStockMovementType('add');
    setStockMovementQty(1);
    setError(null);
    // Intentionally omit `categories` so creating/syncing a category never resets typed product fields.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productToEdit, isOpen]);

  if (!isOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError('O nome do produto é obrigatório.');
      return;
    }

    const priceNum = typeof price === 'number' ? price : parseCurrencyToNumber(price);
    if (isNaN(priceNum) || priceNum <= 0) {
      setError('Informe um preço de venda válido maior que zero (Ex: R$ 19,90).');
      return;
    }

    const trimmedExternalUrl = imageUrl.trim();
    if (trimmedExternalUrl.startsWith('data:')) {
      setError('Imagens em Base64 não devem ser coladas no link. Use câmera ou galeria para salvar de forma otimizada.');
      return;
    }

    const costNum = typeof costPrice === 'number' ? costPrice : parseCurrencyToNumber(costPrice);

    const cleanStockStr = stock.toString().replace(',', '.').trim();
    const stockNum = cleanStockStr !== '' && !isNaN(parseFloat(cleanStockStr))
      ? Math.max(0, parseFloat(cleanStockStr))
      : 1;

    const cleanMinStockStr = minStock.toString().replace(',', '.').trim();
    const minStockNum = cleanMinStockStr !== '' && !isNaN(parseFloat(cleanMinStockStr))
      ? Math.max(0, parseFloat(cleanMinStockStr))
      : 0;

    const selectedCategory =
      localCategories.find((c) => c.id === categoryId) ||
      categories.find((c) => c.id === categoryId);
    const activeCompanyId = companyId || getTenantId();
    const targetProductId = productToEdit ? productToEdit.id : generateNewProductId();

    try {
      setIsSaving(true);
      setError(null);

      let nextImageStoragePath = productToEdit?.imageStoragePath || '';
      let nextThumbStoragePath = productToEdit?.thumbnailStoragePath || '';
      let nextImageUpdatedAt = productToEdit?.imageUpdatedAt || '';
      let nextImageUrl = productToEdit?.imageUrl || '';
      const oldStoragePathsToCleanup: Array<string | undefined> = [];

      if (pendingProcessedImages) {
        const uploaded = await uploadProductImages(
          activeCompanyId,
          targetProductId,
          pendingProcessedImages.processed
        );

        if (
          productToEdit?.imageStoragePath &&
          productToEdit.imageStoragePath !== uploaded.imageStoragePath
        ) {
          oldStoragePathsToCleanup.push(productToEdit.imageStoragePath);
        }
        if (
          productToEdit?.thumbnailStoragePath &&
          productToEdit.thumbnailStoragePath !== uploaded.thumbnailStoragePath
        ) {
          oldStoragePathsToCleanup.push(productToEdit.thumbnailStoragePath);
        }

        nextImageStoragePath = uploaded.imageStoragePath;
        nextThumbStoragePath = uploaded.thumbnailStoragePath;
        nextImageUpdatedAt = uploaded.imageUpdatedAt;
        // Remove qualquer Base64 legado desse item após upload confirmado no Storage
        nextImageUrl = '';
      } else if (removeExistingImage) {
        if (productToEdit?.imageStoragePath) {
          oldStoragePathsToCleanup.push(productToEdit.imageStoragePath);
        }
        if (productToEdit?.thumbnailStoragePath) {
          oldStoragePathsToCleanup.push(productToEdit.thumbnailStoragePath);
        }
        nextImageStoragePath = '';
        nextThumbStoragePath = '';
        nextImageUpdatedAt = '';
        nextImageUrl = '';
      } else if (trimmedExternalUrl && trimmedExternalUrl !== (productToEdit?.imageUrl || '')) {
        if (productToEdit?.imageStoragePath) {
          oldStoragePathsToCleanup.push(productToEdit.imageStoragePath);
        }
        if (productToEdit?.thumbnailStoragePath) {
          oldStoragePathsToCleanup.push(productToEdit.thumbnailStoragePath);
        }
        nextImageStoragePath = '';
        nextThumbStoragePath = '';
        nextImageUpdatedAt = new Date().toISOString();
        nextImageUrl = trimmedExternalUrl;
      }

      const productPayload = {
        name: formatTitleCase(name.trim()),
        code: code.trim() || `#${Math.floor(10000 + Math.random() * 90000)}`,
        barcode: barcode.trim() || '',
        categoryId: categoryId || '',
        categoryName: selectedCategory?.name || '',
        price: priceNum,
        costPrice: costNum,
        stock: stockNum,
        minStock: minStockNum,
        unit: unit.trim().toUpperCase() || 'UN',
        imageUrl: nextImageUrl,
        imageStoragePath: nextImageStoragePath,
        thumbnailStoragePath: nextThumbStoragePath,
        imageUpdatedAt: nextImageUpdatedAt,
      };

      if (productToEdit) {
        await updateProduct(productToEdit.id, productPayload);
      } else {
        await createProduct({
          id: targetProductId,
          ...productPayload,
        });
      }

      // Exclui versões antigas do Storage SOMENTE após confirmar atualização no Firestore
      if (activeCompanyId && oldStoragePathsToCleanup.length > 0) {
        await deleteStorageFilesIfUnused(activeCompanyId, oldStoragePathsToCleanup, (path) =>
          isStoragePathReferencedElsewhere(path, targetProductId)
        );
      }

      onSuccess?.();
      onClose();
    } catch (err: any) {
      console.error('Erro ao salvar produto:', err);
      setError(err.message || 'Falha ao salvar produto no banco de dados.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = () => {
    if (!productToEdit) return;
    setIsConfirmDeleteOpen(true);
  };

  const handleConfirmDelete = async () => {
    if (!productToEdit) return;
    try {
      setIsDeleting(true);
      await deleteProduct(productToEdit.id);
      setIsConfirmDeleteOpen(false);
      onSuccess?.();
      onClose();
    } catch (err: any) {
      console.error('Erro ao excluir produto:', err);
      setError(err.message || 'Falha ao excluir produto.');
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-slate-950/70 backdrop-blur-xs p-0 sm:p-4 overflow-x-hidden">
      <div
        className="w-full sm:max-w-xl bg-white dark:bg-slate-900 rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col max-h-[94vh] sm:max-h-[90vh] overflow-hidden animate-in zoom-in-95 duration-200 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 sm:px-6 py-3.5 sm:py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between bg-slate-50 dark:bg-slate-800/80 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-orange-500 text-white flex items-center justify-center font-bold">
              <Package className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-extrabold text-slate-900 dark:text-slate-100 text-base">
                {productToEdit ? 'Editar Produto' : 'Novo Produto'}
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 font-medium">Controle de estoque e precificação</p>
            </div>
          </div>
          <button
            id="btn-close-product-form"
            onClick={onClose}
            className="w-8 h-8 rounded-full bg-slate-200 dark:bg-slate-700 hover:bg-slate-300 dark:hover:bg-slate-600 text-slate-700 dark:text-slate-200 flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 space-y-4">
          {error && (
            <div className="p-3 bg-red-50 dark:bg-red-950/60 border border-red-200 dark:border-red-900/60 text-red-700 dark:text-red-300 text-xs rounded-xl flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* FOTO DO PRODUTO (COMPACTO E PRODUTIVO) */}
          {(() => {
            const hasExistingStoredPhoto =
              !removeExistingImage && !pendingProcessedImages && hasProductImage(productToEdit);
            const hasAnyPhoto = Boolean(
              pendingProcessedImages || imageUrl.trim() || hasExistingStoredPhoto
            );

            return (
              <div
                id="section-product-photo-top"
                className="p-2.5 sm:p-3 bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700 rounded-2xl space-y-1.5"
              >
                <div className="flex items-center gap-2.5">
                  {/* Miniatura / Prévia da foto */}
                  <div className="relative w-12 h-12 sm:w-14 sm:h-14 rounded-xl overflow-hidden bg-slate-200 dark:bg-slate-700 border border-slate-300 dark:border-slate-600 flex items-center justify-center shrink-0 group shadow-2xs">
                    {isProcessingImage ? (
                      <div className="w-5 h-5 border-2 border-orange-500 border-t-transparent rounded-full animate-spin" />
                    ) : pendingProcessedImages ? (
                      <>
                        <img
                          src={pendingProcessedImages.previewUrl}
                          alt="Prévia WebP"
                          className="w-full h-full object-cover cursor-pointer"
                          onClick={() => setIsPreviewZoomOpen(true)}
                        />
                        <button
                          type="button"
                          onClick={() => setIsPreviewZoomOpen(true)}
                          className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white cursor-zoom-in"
                          title="Ver zoom da foto"
                        >
                          <ZoomIn className="w-4 h-4 text-white" />
                        </button>
                      </>
                    ) : imageUrl.trim() ? (
                      <>
                        <img
                          src={imageUrl}
                          alt="Foto"
                          referrerPolicy="no-referrer"
                          className="w-full h-full object-cover cursor-pointer"
                          onClick={() => setIsPreviewZoomOpen(true)}
                          onError={(e) => {
                            (e.target as HTMLElement).style.display = 'none';
                          }}
                        />
                        <button
                          type="button"
                          onClick={() => setIsPreviewZoomOpen(true)}
                          className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white cursor-zoom-in"
                          title="Ver zoom da foto"
                        >
                          <ZoomIn className="w-4 h-4 text-white" />
                        </button>
                      </>
                    ) : hasExistingStoredPhoto && productToEdit ? (
                      <>
                        <LazyProductImage
                          product={productToEdit}
                          variant="principal"
                          eager={true}
                          alt={productToEdit.name}
                          className="w-full h-full object-cover cursor-pointer"
                          onClick={() => setIsPreviewZoomOpen(true)}
                        />
                        <button
                          type="button"
                          onClick={() => setIsPreviewZoomOpen(true)}
                          className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white cursor-zoom-in"
                          title="Ver zoom da foto"
                        >
                          <ZoomIn className="w-4 h-4 text-white" />
                        </button>
                      </>
                    ) : (
                      <div className="flex flex-col items-center justify-center text-slate-400 dark:text-slate-500">
                        <Camera className="w-5 h-5 stroke-[1.5]" />
                      </div>
                    )}
                  </div>

                  {/* Fila compacta: Câmera, Galeria e Campo de Link na frente */}
                  <div className="flex-1 min-w-0 flex items-center gap-1.5 sm:gap-2">
                    <button
                      type="button"
                      id="btn-open-camera-photo"
                      disabled={isProcessingImage || isSaving}
                      onClick={() => setIsPhotoCameraOpen(true)}
                      className="w-9 h-9 sm:w-10 sm:h-10 bg-orange-500 hover:bg-orange-600 active:scale-95 disabled:opacity-50 text-white rounded-xl flex items-center justify-center shrink-0 shadow-2xs transition-all cursor-pointer"
                      title="Tirar foto com a câmera"
                    >
                      <Camera className="w-4 h-4 sm:w-4.5 sm:h-4.5" />
                    </button>

                    <label
                      htmlFor="input-upload-product-photo"
                      className="w-9 h-9 sm:w-10 sm:h-10 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 active:scale-95 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-600 rounded-xl flex items-center justify-center shrink-0 shadow-2xs transition-all cursor-pointer"
                      title="Escolher foto da galeria"
                    >
                      <Upload className="w-4 h-4 sm:w-4.5 sm:h-4.5 text-slate-600 dark:text-slate-300" />
                      <input
                        type="file"
                        id="input-upload-product-photo"
                        accept="image/*"
                        onChange={handleFileUpload}
                        className="hidden"
                      />
                    </label>

                    <div className="relative flex-1 min-w-0">
                      <input
                        type="url"
                        id="input-prod-image-url"
                        value={imageUrl.startsWith('data:') ? '' : imageUrl}
                        onChange={(e) => {
                          setPendingProcessedImages((prev) => {
                            if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
                            return null;
                          });
                          setRemoveExistingImage(false);
                          setImageUrl(e.target.value);
                        }}
                        placeholder={
                          pendingProcessedImages
                            ? 'Foto WebP pronta para envio'
                            : hasExistingStoredPhoto
                            ? 'Foto WebP otimizada salva'
                            : 'Link externo (URL https://...)'
                        }
                        className="w-full h-9 sm:h-10 px-3 text-xs bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-xl focus:outline-hidden focus:ring-1 focus:ring-orange-500 text-slate-700 dark:text-slate-200 placeholder:text-slate-400 dark:placeholder:text-slate-500 font-medium"
                      />
                    </div>

                    {hasAnyPhoto && (
                      <button
                        type="button"
                        id="btn-remove-product-photo"
                        onClick={() => {
                          setPendingProcessedImages((prev) => {
                            if (prev?.previewUrl) URL.revokeObjectURL(prev.previewUrl);
                            return null;
                          });
                          setImageUrl('');
                          setRemoveExistingImage(true);
                        }}
                        className="w-9 h-9 sm:w-10 sm:h-10 bg-red-50 dark:bg-red-950/60 hover:bg-red-100 dark:hover:bg-red-900/60 text-red-600 dark:text-red-400 border border-red-200 dark:border-red-800 rounded-xl flex items-center justify-center shrink-0 transition-colors cursor-pointer"
                        title="Remover foto"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {pendingProcessedImages && (
                  <p className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-400 px-1">
                    WebP otimizada: Miniatura {formatBytesCompact(pendingProcessedImages.processed.thumbBytes)} ({pendingProcessedImages.processed.thumbWidth}x{pendingProcessedImages.processed.thumbHeight}) • Principal {formatBytesCompact(pendingProcessedImages.processed.principalBytes)} ({pendingProcessedImages.processed.principalWidth}x{pendingProcessedImages.processed.principalHeight})
                  </p>
                )}
              </div>
            );
          })()}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">Código do Item *</label>
              <input
                type="text"
                required
                id="input-prod-code"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="#00018"
                className="w-full px-3 py-2 text-xs font-mono font-bold bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">Unidade (UN, KG, CX...)</label>
              <select
                id="select-prod-unit"
                value={unit}
                onChange={(e) => setUnit(e.target.value)}
                className="w-full px-3 py-2 text-xs font-bold bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500 text-slate-900 dark:text-slate-100"
              >
                <option value="UN">UN (Unidade)</option>
                <option value="KG">KG (Quilo)</option>
                <option value="CX">CX (Caixa)</option>
                <option value="MT">MT (Metro)</option>
                <option value="LT">LT (Litro)</option>
                <option value="GL">GL (Galão)</option>
                <option value="SC">SC (Saco)</option>
                <option value="PCT">PCT (Pacote)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">Nome do Produto *</label>
            <input
              type="text"
              required
              id="input-prod-name"
              value={name}
              onChange={(e) => setName(formatTitleCase(e.target.value))}
              placeholder="Ex: Lápis de Pedreiro, Cimento Cola, Broca 10mm..."
              className="w-full px-3.5 py-2.5 text-xs font-semibold bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-orange-500 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">Preço de Venda *</label>
              <CurrencyInput
                id="input-prod-price"
                value={price}
                onChange={(val) => setPrice(val)}
                required
                className="w-full py-2 text-sm font-black text-blue-950 dark:text-blue-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-orange-500 shadow-2xs"
              />
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">Preço de Custo</label>
              <CurrencyInput
                id="input-prod-cost"
                value={costPrice}
                onChange={(val) => setCostPrice(val)}
                className="w-full py-2 text-sm font-bold text-slate-700 dark:text-slate-300 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-slate-400 shadow-2xs"
              />
            </div>
          </div>

          {/* Real-time Profit Difference & Profit Margin Display */}
          {(() => {
            const saleNum = typeof price === 'number' ? price : parseCurrencyToNumber(price);
            const costNum = typeof costPrice === 'number' ? costPrice : parseCurrencyToNumber(costPrice);
            const diff = saleNum - costNum;
            const margin = saleNum > 0 ? (diff / saleNum) * 100 : 0;
            const markup = costNum > 0 ? (diff / costNum) * 100 : 0;

            if (saleNum === 0 && costNum === 0) return null;

            return (
              <div
                id="box-product-margin-preview"
                className={`p-1.5 sm:p-2 rounded-xl border transition-all ${
                  diff > 0
                    ? 'bg-emerald-50/70 dark:bg-emerald-950/40 border-emerald-200/90 dark:border-emerald-800/80 text-emerald-950 dark:text-emerald-200'
                    : diff < 0
                    ? 'bg-rose-50/70 dark:bg-rose-950/40 border-rose-200/90 dark:border-rose-800/80 text-rose-950 dark:text-rose-200'
                    : 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-800 dark:text-slate-200'
                }`}
              >
                <div className="grid grid-cols-3 gap-1.5 text-center">
                  <div className="bg-white/90 dark:bg-slate-900/90 px-2 py-1.5 rounded-lg border border-slate-100 dark:border-slate-800 shadow-2xs flex flex-col justify-center">
                    <span className="text-[9px] font-bold text-slate-500 dark:text-slate-400 block uppercase leading-tight truncate">
                      Lucro
                    </span>
                    <strong
                      className={`text-xs font-black block leading-snug mt-0.5 truncate ${
                        diff > 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : diff < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {diff > 0 ? '+' : ''}
                      {formatCurrency(diff)}
                    </strong>
                  </div>

                  <div className="bg-white/90 dark:bg-slate-900/90 px-2 py-1.5 rounded-lg border border-slate-100 dark:border-slate-800 shadow-2xs flex flex-col justify-center">
                    <span className="text-[9px] font-bold text-slate-500 dark:text-slate-400 block uppercase leading-tight truncate">
                      Margem Venda
                    </span>
                    <strong
                      className={`text-xs font-black block leading-snug mt-0.5 truncate ${
                        margin > 0
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : margin < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : 'text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {margin.toFixed(1)}%
                    </strong>
                  </div>

                  <div className="bg-white/90 dark:bg-slate-900/90 px-2 py-1.5 rounded-lg border border-slate-100 dark:border-slate-800 shadow-2xs flex flex-col justify-center">
                    <span className="text-[9px] font-bold text-slate-500 dark:text-slate-400 block uppercase leading-tight truncate">
                      Markup Custo
                    </span>
                    <strong className="text-xs font-black text-slate-800 dark:text-slate-200 block leading-snug mt-0.5 truncate">
                      {costNum > 0 ? `${markup.toFixed(1)}%` : '—'}
                    </strong>
                  </div>
                </div>
              </div>
            );
          })()}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">Estoque</label>
              <div className="flex items-center gap-2">
                <div
                  id="input-prod-stock"
                  className="flex-1 h-8 sm:h-9 px-3.5 rounded-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex items-center justify-between shadow-2xs select-none"
                >
                  <span className="text-xs sm:text-sm font-black text-slate-900 dark:text-slate-100">
                    {isNaN(parseInt(stock.toString(), 10)) ? 0 : parseInt(stock.toString(), 10)}
                  </span>
                  <span className="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase">
                    {unit || 'UN'}
                  </span>
                </div>
                <button
                  type="button"
                  id="btn-toggle-stock-movement"
                  onClick={() => {
                    setStockMovementType('add');
                    setStockMovementQty(1);
                    setIsStockMovementOpen(true);
                  }}
                  className={`w-8 h-8 sm:w-9 sm:h-9 rounded-full flex items-center justify-center shrink-0 border transition-colors cursor-pointer shadow-2xs ${
                    isStockMovementOpen
                      ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-600 dark:text-blue-400 border-blue-300 dark:border-blue-700'
                      : 'bg-white dark:bg-slate-900 text-slate-500 dark:text-slate-400 border-slate-200 dark:border-slate-700 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-slate-800 hover:border-blue-200 dark:hover:border-blue-600'
                  }`}
                  title="Movimentar estoque (Adicionar ou Retirar)"
                  aria-label="Movimentar estoque"
                >
                  <ArrowUpDown className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div>
              <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block mb-1">Estoque Mínimo</label>
              <QuantityStepper
                id="input-prod-min-stock"
                value={isNaN(parseInt(minStock.toString(), 10)) ? 0 : parseInt(minStock.toString(), 10)}
                onChange={(val) => setMinStock(val.toString())}
                min={0}
                size="md"
                className="w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">Categoria</label>
                <button
                  type="button"
                  id="btn-toggle-quick-category"
                  onClick={() => {
                    setIsQuickAddCategory(!isQuickAddCategory);
                    setQuickCategoryError(null);
                  }}
                  className="text-[11px] font-bold text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 flex items-center gap-1 cursor-pointer transition-colors"
                  title="Criar nova categoria"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Nova Categoria</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <select
                  id="select-prod-category"
                  value={categoryId}
                  onChange={(e) => setCategoryId(e.target.value)}
                  className="flex-1 px-3 py-2 text-xs font-medium bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-500 text-slate-900 dark:text-slate-100"
                >
                  <option value="">Sem categoria</option>
                  {localCategories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  id="btn-add-category-inline"
                  onClick={() => {
                    setIsQuickAddCategory(!isQuickAddCategory);
                    setQuickCategoryError(null);
                  }}
                  title="Criar nova categoria"
                  className={`h-[38px] w-[38px] rounded-xl flex items-center justify-center shrink-0 border transition-all cursor-pointer ${
                    isQuickAddCategory
                      ? 'bg-blue-600 border-blue-600 text-white shadow-xs'
                      : 'bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 active:scale-95'
                  }`}
                >
                  <Plus className={`w-4 h-4 transition-transform ${isQuickAddCategory ? 'rotate-45' : ''}`} />
                </button>
              </div>

              {/* Box expansível para cadastrar nova categoria */}
              {isQuickAddCategory && (
                <div className="mt-2 p-2.5 bg-blue-50/90 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-900/60 rounded-xl space-y-2 animate-in fade-in slide-in-from-top-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-blue-900 dark:text-blue-200 flex items-center gap-1">
                      <Tag className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                      Criar Categoria Rápida
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsQuickAddCategory(false)}
                      className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 p-0.5 rounded-full cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      id="input-quick-category-name"
                      placeholder="Nome da categoria (ex: Chaves, Ferramentas)"
                      value={quickCategoryName}
                      onChange={(e) => setQuickCategoryName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleSaveQuickCategory();
                        }
                      }}
                      autoFocus
                      className="flex-1 px-2.5 py-1.5 text-xs bg-white dark:bg-slate-800 border border-blue-300 dark:border-blue-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 font-medium text-slate-800 dark:text-slate-100"
                    />
                    <button
                      type="button"
                      id="btn-save-quick-category"
                      onClick={handleSaveQuickCategory}
                      disabled={isSavingCategory || !quickCategoryName.trim()}
                      className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded-lg text-xs font-bold shrink-0 flex items-center gap-1 shadow-xs cursor-pointer"
                    >
                      {isSavingCategory ? (
                        <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      ) : (
                        <Check className="w-3.5 h-3.5" />
                      )}
                      <span>Salvar</span>
                    </button>
                  </div>

                  {/* Cores rápidas */}
                  <div className="flex items-center gap-1.5 pt-0.5">
                    <span className="text-[10px] font-semibold text-slate-500 dark:text-slate-400">Cor:</span>
                    <div className="flex items-center gap-1">
                      {CATEGORY_COLORS.map((c) => (
                        <button
                          key={c}
                          type="button"
                          onClick={() => setQuickCategoryColor(c)}
                          className={`w-4 h-4 rounded-full transition-transform cursor-pointer ${
                            quickCategoryColor === c ? 'scale-125 ring-2 ring-blue-500 ring-offset-1' : 'hover:scale-110'
                          }`}
                          style={{ backgroundColor: c }}
                        />
                      ))}
                    </div>
                  </div>

                  {quickCategoryError && (
                    <p className="text-[11px] text-red-600 dark:text-red-400 font-medium">{quickCategoryError}</p>
                  )}
                </div>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-bold text-slate-700 dark:text-slate-300 block">
                  Código de Barras (EAN)
                </label>
                {scanSuccessFeedback && (
                  <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 flex items-center gap-1 animate-in fade-in">
                    <Check className="w-3 h-3" />
                    Lido da Câmera!
                  </span>
                )}
              </div>

              <div className="relative flex items-center">
                <input
                  type="text"
                  id="input-prod-barcode"
                  value={barcode}
                  onChange={(e) => setBarcode(e.target.value)}
                  placeholder="7891234560020"
                  className={`w-full pl-3 pr-20 py-2 text-xs font-mono font-semibold bg-white dark:bg-slate-800 border rounded-xl focus:outline-hidden transition-all text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 ${
                    scanSuccessFeedback
                      ? 'border-emerald-500 ring-2 ring-emerald-500/20 bg-emerald-50/30 dark:bg-emerald-950/30'
                      : 'border-slate-300 dark:border-slate-600 focus:ring-2 focus:ring-orange-500'
                  }`}
                />

                {/* Camera Scanner Trigger Button inside the barcode field */}
                <div className="absolute right-1 flex items-center gap-1">
                  {barcode && (
                    <button
                      type="button"
                      onClick={() => setBarcode('')}
                      title="Limpar código de barras"
                      className="p-1 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-slate-700 rounded-lg transition-colors cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    id="btn-scan-barcode-camera"
                    onClick={() => setIsCameraScannerOpen(true)}
                    title="Usar câmera do celular para escanear código de barras"
                    className="px-2 py-1 bg-orange-500 hover:bg-orange-600 active:scale-95 text-white text-[11px] font-bold rounded-lg flex items-center gap-1 shadow-2xs transition-all cursor-pointer"
                  >
                    <Barcode className="w-3.5 h-3.5" />
                    <span>Ler</span>
                  </button>
                </div>
              </div>
              <p className="text-[10px] text-slate-400 dark:text-slate-500 mt-1">
                Toque no botão para ler o código direto da embalagem
              </p>
            </div>
          </div>

          <div className="pt-3 pb-1 flex items-center justify-end gap-2.5 border-t border-slate-200 dark:border-slate-800 shrink-0">
            <button
              type="button"
              id="btn-cancel-product-form"
              onClick={onClose}
              disabled={isSaving}
              className="px-4 py-2 border border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300 font-bold text-xs rounded-xl hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer transition-colors"
            >
              Cancelar
            </button>
            <button
              type="submit"
              id="btn-save-product"
              disabled={isSaving}
              className="px-5 py-2 bg-orange-500 hover:bg-orange-600 active:scale-98 text-white font-bold text-xs rounded-xl shadow-xs flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Save className="w-4 h-4 shrink-0" />
              <span>{isSaving ? 'Salvando...' : (productToEdit ? 'Salvar Alteração' : 'Salvar Produto')}</span>
            </button>
          </div>
        </form>
      </div>

      {/* Camera Photo Capture Modal */}
      <CameraCaptureModal
        isOpen={isPhotoCameraOpen}
        onClose={() => setIsPhotoCameraOpen(false)}
        onCapture={(capturedDataUrl) => {
          applyProcessedPhoto(capturedDataUrl);
        }}
      />

      {/* Camera Barcode Scanner Modal */}
      <CameraBarcodeScannerModal
        isOpen={isCameraScannerOpen}
        onClose={() => setIsCameraScannerOpen(false)}
        onScan={(scanned) => {
          setBarcode(scanned);
          setScanSuccessFeedback(true);
          setTimeout(() => setScanSuccessFeedback(false), 3000);
        }}
        title="Escanear Código de Barras do Produto"
        subtitle="Aponte a câmera para o código de barras ou EAN impresso na embalagem"
      />

      {/* Confirmation Modal for Delete */}
      <ConfirmModal
        isOpen={isConfirmDeleteOpen}
        title="Excluir Produto"
        message="Tem certeza de que deseja remover permanentemente este produto do sistema?"
        itemName={productToEdit ? `${productToEdit.name} (${productToEdit.code})` : undefined}
        confirmText="Sim, Excluir"
        cancelText="Cancelar"
        isLoading={isDeleting}
        onConfirm={handleConfirmDelete}
        onClose={() => setIsConfirmDeleteOpen(false)}
      />

      {/* Stock Movement Modal on top */}
      {isStockMovementOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-3 sm:p-4 animate-in fade-in duration-150"
          onClick={() => setIsStockMovementOpen(false)}
        >
          <div
            className="w-full max-w-sm sm:max-w-md bg-blue-50/95 dark:bg-slate-900 border border-blue-200 dark:border-blue-900/50 rounded-2xl p-3 sm:p-3.5 shadow-2xl animate-in zoom-in-95 duration-150"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <ArrowUpDown className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span className="text-xs font-black text-slate-800 dark:text-slate-200 truncate">
                  Movimentação de Estoque
                </span>
                {name && (
                  <span className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate hidden xs:inline">
                    • {name}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setIsStockMovementOpen(false)}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 text-xs font-bold cursor-pointer shrink-0 ml-2"
              >
                Fechar
              </button>
            </div>

            {/* Operation Toggle: Adicionar vs Retirar */}
            <div className="grid grid-cols-2 gap-2 mb-2.5">
              <button
                type="button"
                onClick={() => setStockMovementType('add')}
                className={`py-1.5 px-3 rounded-xl font-black text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                  stockMovementType === 'add'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-750'
                }`}
              >
                <PackagePlus className="w-3.5 h-3.5" />
                <span>+ Adicionar (Entrada)</span>
              </button>

              <button
                type="button"
                onClick={() => setStockMovementType('remove')}
                className={`py-1.5 px-3 rounded-xl font-black text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                  stockMovementType === 'remove'
                    ? 'bg-rose-600 text-white shadow-xs'
                    : 'bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-750'
                }`}
              >
                <PackageMinus className="w-3.5 h-3.5" />
                <span>- Retirar (Saída)</span>
              </button>
            </div>

            {/* Amount to move */}
            <div className="mb-2.5">
              <QuantityStepper
                id="stepper-stock-move-qty"
                value={stockMovementQty}
                onChange={(val) => setStockMovementQty(Math.max(1, val))}
                min={1}
                size="md"
                className="w-full"
              />
            </div>

            {/* Calculation preview & Apply */}
            {(() => {
              const curStock = isNaN(parseInt(stock.toString(), 10)) ? 0 : parseInt(stock.toString(), 10);
              const delta = stockMovementType === 'add' ? stockMovementQty : -stockMovementQty;
              const targetStock = Math.max(0, curStock + delta);
              return (
                <div className="flex items-center justify-between bg-white dark:bg-slate-900 px-3 py-2 rounded-xl border border-blue-100 dark:border-blue-900/50">
                  <div className="text-xs">
                    <span className="text-slate-500 dark:text-slate-400">Novo Estoque: </span>
                    <strong className="font-bold text-slate-700 dark:text-slate-300">{curStock}</strong>
                    <span
                      className={
                        stockMovementType === 'add'
                          ? 'text-emerald-600 dark:text-emerald-400 font-bold mx-1'
                          : 'text-rose-600 dark:text-rose-400 font-bold mx-1'
                      }
                    >
                      {stockMovementType === 'add' ? `+ ${stockMovementQty}` : `- ${stockMovementQty}`}
                    </span>
                    <span>= </span>
                    <strong
                      className={`text-sm font-black ${
                        stockMovementType === 'add'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : 'text-rose-600 dark:text-rose-400'
                      }`}
                    >
                      {targetStock} {unit || 'UN'}
                    </strong>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setStock(targetStock.toString());
                      setStockMovementQty(1);
                      setIsStockMovementOpen(false);
                    }}
                    className="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-black text-xs shadow-2xs cursor-pointer flex items-center gap-1 active:scale-95 transition-all"
                  >
                    <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                    <span>Aplicar</span>
                  </button>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Image Zoom Modal Preview */}
      {isPreviewZoomOpen &&
        (pendingProcessedImages || imageUrl.trim() || (!removeExistingImage && hasProductImage(productToEdit))) && (
          <ProductImageZoomModal
            isOpen={isPreviewZoomOpen}
            onClose={() => setIsPreviewZoomOpen(false)}
            imageUrl={pendingProcessedImages?.previewUrl || imageUrl.trim() || undefined}
            product={!pendingProcessedImages && !imageUrl.trim() ? productToEdit : undefined}
            productName={name || 'Prévia do Produto'}
            productCode={code}
            productPrice={typeof price === 'number' ? price : parseCurrencyToNumber(price)}
            productStock={parseInt(stock, 10) || 0}
            productUnit={unit}
          />
        )}
    </div>
  );
};
