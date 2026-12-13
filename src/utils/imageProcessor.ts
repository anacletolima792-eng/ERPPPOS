// ==================== PRODUCT IMAGE WEBP PROCESSOR ====================
// Padroniza qualquer imagem (File, Blob ou Data URL) em duas versões WebP:
// - Miniatura (thumb.webp): máx 100x100 px, qualidade ~75%, meta <= 15 KB
// - Principal (principal.webp): máx 400x400 px, qualidade ~80%, meta 20-60 KB
// Preserva proporção original, nunca aumenta resolução (no upscaling) e remove metadados EXIF via Canvas.

export const MAX_ORIGINAL_IMAGE_BYTES = 10 * 1024 * 1024; // 10 MB
export const THUMB_MAX_DIM = 100;
export const THUMB_INITIAL_QUALITY = 0.75;
export const THUMB_TARGET_MAX_BYTES = 15 * 1024; // 15 KB

export const PRINCIPAL_MAX_DIM = 400;
export const PRINCIPAL_INITIAL_QUALITY = 0.8;
export const PRINCIPAL_TARGET_MAX_BYTES = 60 * 1024; // 60 KB

const ALLOWED_IMAGE_MIME_PREFIX = 'image/';

export interface ProcessedProductImages {
  thumbBlob: Blob;
  thumbBytes: number;
  thumbWidth: number;
  thumbHeight: number;
  principalBlob: Blob;
  principalBytes: number;
  principalWidth: number;
  principalHeight: number;
  originalBytes: number;
  originalWidth: number;
  originalHeight: number;
  mimeType: 'image/webp';
}

export interface AspectDimensions {
  width: number;
  height: number;
}

/**
 * Calcula dimensões proporcionais sem deformar e sem ampliar imagens menores que o limite.
 */
export function computeAspectFitDimensions(
  srcWidth: number,
  srcHeight: number,
  maxWidth: number,
  maxHeight: number
): AspectDimensions {
  if (srcWidth <= 0 || srcHeight <= 0) {
    return { width: 1, height: 1 };
  }
  const scale = Math.min(1, maxWidth / srcWidth, maxHeight / srcHeight);
  return {
    width: Math.max(1, Math.round(srcWidth * scale)),
    height: Math.max(1, Math.round(srcHeight * scale)),
  };
}

export function validateImageFile(file: File): void {
  if (!file) {
    throw new Error('Nenhum arquivo de imagem selecionado.');
  }
  if (!file.type || !file.type.toLowerCase().startsWith(ALLOWED_IMAGE_MIME_PREFIX)) {
    throw new Error('Formato inválido. Selecione uma imagem (JPG, PNG, WebP ou GIF).');
  }
  if (file.size <= 0) {
    throw new Error('O arquivo de imagem selecionado está vazio.');
  }
  if (file.size > MAX_ORIGINAL_IMAGE_BYTES) {
    throw new Error('A imagem selecionada excede o limite de 10 MB. Escolha um arquivo menor.');
  }
}

export function estimateDataUrlBytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return dataUrl.length;
  const base64Part = dataUrl.slice(commaIdx + 1);
  return Math.floor((base64Part.length * 3) / 4);
}

const canvasToBlob = (
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number
): Promise<Blob> => {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Falha ao codificar a imagem no navegador.'));
          return;
        }
        resolve(blob);
      },
      mimeType,
      quality
    );
  });
};

const loadHtmlImageFromSource = (src: string): Promise<HTMLImageElement> => {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Não foi possível decodificar a imagem selecionada.'));
    img.src = src;
  });
};

async function encodeWebPWithSizeBudget(
  sourceImg: HTMLImageElement,
  targetMaxDim: number,
  initialQuality: number,
  maxBytes: number
): Promise<{ blob: Blob; width: number; height: number }> {
  const srcW = sourceImg.naturalWidth || sourceImg.width;
  const srcH = sourceImg.naturalHeight || sourceImg.height;
  let { width, height } = computeAspectFitDimensions(srcW, srcH, targetMaxDim, targetMaxDim);

  const renderAt = async (w: number, h: number, q: number): Promise<Blob> => {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Contexto gráfico indisponível para processamento da imagem.');
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // Limpa fundo transparente preservando transparência em WebP
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(sourceImg, 0, 0, w, h);

    const webpBlob = await canvasToBlob(canvas, 'image/webp', q);
    return webpBlob;
  };

  // Tentativas de qualidade mantendo resolução alvo (sem distorcer e sem ampliar)
  const qualitySteps = [
    initialQuality,
    Math.max(0.4, initialQuality - 0.1),
    Math.max(0.35, initialQuality - 0.2),
    0.35,
  ];

  let bestBlob = await renderAt(width, height, qualitySteps[0]);
  if (bestBlob.size <= maxBytes) {
    return { blob: bestBlob, width, height };
  }

  for (let i = 1; i < qualitySteps.length; i++) {
    const candidate = await renderAt(width, height, qualitySteps[i]);
    if (candidate.size < bestBlob.size) {
      bestBlob = candidate;
    }
    if (bestBlob.size <= maxBytes) {
      return { blob: bestBlob, width, height };
    }
  }

  // Último recurso para fotos extremamente ruidosas: redução suave proporcional
  for (const scaleFactor of [0.85, 0.72]) {
    const nextW = Math.max(1, Math.round(width * scaleFactor));
    const nextH = Math.max(1, Math.round(height * scaleFactor));
    const candidate = await renderAt(nextW, nextH, 0.55);
    if (candidate.size < bestBlob.size) {
      bestBlob = candidate;
      width = nextW;
      height = nextH;
    }
    if (bestBlob.size <= maxBytes) {
      break;
    }
  }

  return { blob: bestBlob, width, height };
}

/**
 * Converte File, Blob ou DataURL (Base64) nas duas versões padronizadas em WebP.
 */
export async function processProductImage(
  input: File | Blob | string
): Promise<ProcessedProductImages> {
  let objectUrlToRevoke: string | null = null;
  let originalBytes = 0;
  let src = '';

  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed.startsWith('data:image/')) {
      throw new Error('Fonte de imagem inválida para processamento.');
    }
    originalBytes = estimateDataUrlBytes(trimmed);
    src = trimmed;
  } else {
    if (input instanceof File) {
      validateImageFile(input);
    } else if (input.size <= 0 || input.size > MAX_ORIGINAL_IMAGE_BYTES) {
      throw new Error('Imagem fora do limite permitido (máximo 10 MB).');
    }
    originalBytes = input.size;
    objectUrlToRevoke = URL.createObjectURL(input);
    src = objectUrlToRevoke;
  }

  try {
    const img = await loadHtmlImageFromSource(src);
    const originalWidth = img.naturalWidth || img.width;
    const originalHeight = img.naturalHeight || img.height;

    const [thumbResult, principalResult] = await Promise.all([
      encodeWebPWithSizeBudget(img, THUMB_MAX_DIM, THUMB_INITIAL_QUALITY, THUMB_TARGET_MAX_BYTES),
      encodeWebPWithSizeBudget(
        img,
        PRINCIPAL_MAX_DIM,
        PRINCIPAL_INITIAL_QUALITY,
        PRINCIPAL_TARGET_MAX_BYTES
      ),
    ]);

    return {
      thumbBlob: thumbResult.blob,
      thumbBytes: thumbResult.blob.size,
      thumbWidth: thumbResult.width,
      thumbHeight: thumbResult.height,
      principalBlob: principalResult.blob,
      principalBytes: principalResult.blob.size,
      principalWidth: principalResult.width,
      principalHeight: principalResult.height,
      originalBytes,
      originalWidth,
      originalHeight,
      mimeType: 'image/webp',
    };
  } finally {
    if (objectUrlToRevoke) {
      URL.revokeObjectURL(objectUrlToRevoke);
    }
  }
}

export function formatBytesCompact(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 KB';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 10 ? 0 : 1)} KB`;
  return `${(kb / 1024).toFixed(2)} MB`;
}
