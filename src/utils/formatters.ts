export const formatCurrency = (value: number | undefined | null): string => {
  if (value === undefined || value === null || isNaN(value)) {
    return 'R$ 0,00';
  }
  const isNegative = value < 0;
  const absValue = Math.abs(value);
  try {
    const formatted = new Intl.NumberFormat('pt-BR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(absValue);
    return isNegative ? `-R$ ${formatted}` : `R$ ${formatted}`;
  } catch {
    const fixed = absValue.toFixed(2).replace('.', ',');
    const parts = fixed.split(',');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return isNegative ? `-R$ ${parts.join(',')}` : `R$ ${parts.join(',')}`;
  }
};

export const formatDate = (dateString?: string): string => {
  if (!dateString) return '-';
  try {
    const d = new Date(dateString);
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return dateString;
  }
};

export const formatDateShort = (dateString?: string): string => {
  if (!dateString) return '-';
  try {
    const d = new Date(dateString);
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
    }).format(d);
  } catch {
    return dateString;
  }
};

export const formatTime = (dateString?: string): string => {
  if (!dateString) return '--:--';
  try {
    const d = new Date(dateString);
    return new Intl.DateTimeFormat('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
    }).format(d);
  } catch {
    return '--:--';
  }
};

export const formatPhone = (phone?: string): string => {
  if (!phone) return '';
  const cleaned = phone.replace(/\D/g, '');
  if (cleaned.length === 11) {
    return `(${cleaned.slice(0, 2)}) ${cleaned.slice(2, 7)}-${cleaned.slice(7)}`;
  }
  if (cleaned.length === 10) {
    return `(${cleaned.slice(0, 2)}) ${cleaned.slice(2, 6)}-${cleaned.slice(6)}`;
  }
  return phone;
};

export const formatDocument = (doc?: string): string => {
  if (!doc) return '';
  const cleaned = doc.replace(/\D/g, '');
  if (cleaned.length === 11) {
    // CPF
    return `${cleaned.slice(0, 3)}.${cleaned.slice(3, 6)}.${cleaned.slice(6, 9)}-${cleaned.slice(9)}`;
  }
  if (cleaned.length === 14) {
    // CNPJ
    return `${cleaned.slice(0, 2)}.${cleaned.slice(2, 5)}.${cleaned.slice(5, 8)}/${cleaned.slice(8, 12)}-${cleaned.slice(12)}`;
  }
  return doc;
};

export const formatDateOnly = (dateString?: string): string => {
  if (!dateString) return '-';
  try {
    const parts = dateString.split('-');
    if (parts.length === 3) {
      return `${parts[2]}/${parts[1]}/${parts[0]}`;
    }
    const d = new Date(dateString);
    return new Intl.DateTimeFormat('pt-BR', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    }).format(d);
  } catch {
    return dateString;
  }
};

export const formatMonthYear = (monthString?: string): string => {
  if (!monthString) return '-';
  try {
    const [year, month] = monthString.split('-');
    const months = [
      'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
      'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
    ];
    const monthIndex = parseInt(month, 10) - 1;
    if (monthIndex >= 0 && monthIndex < 12) {
      return `${months[monthIndex]} de ${year}`;
    }
    return monthString;
  } catch {
    return monthString;
  }
};

/**
 * Currency Mask helpers for right-to-left monetary entry (ATM/Caixa style)
 */
export const formatBRLCurrencyInput = (cents: number): string => {
  const value = (cents || 0) / 100;
  return new Intl.NumberFormat('pt-BR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
};

export const parseCurrencyToCents = (val: string | number | undefined | null): number => {
  if (val === undefined || val === null || val === '') return 0;
  if (typeof val === 'number') {
    return Math.round(val * 100);
  }
  const digits = val.replace(/\D/g, '');
  return parseInt(digits, 10) || 0;
};

export const parseCurrencyToNumber = (val: string | number | undefined | null): number => {
  return parseCurrencyToCents(val) / 100;
};

/**
 * Converte o texto para Capitalização onde somente a primeira letra de cada palavra
 * fica em maiúscula e as demais letras da palavra em minúscula.
 * Ex: "cimento cola" -> "Cimento Cola", "LÁPIS PED IRWIN" -> "Lápis Ped Irwin"
 */
export const formatTitleCase = (text: string): string => {
  if (!text) return '';
  return text
    .split(/(\s+)/)
    .map((segment) => {
      if (/^\s+$/.test(segment)) return segment;
      return segment.replace(
        /(^|[-/.,(])([a-zA-ZÀ-ÿ\u00C0-\u017F])([a-zA-ZÀ-ÿ\u00C0-\u017F]*)/g,
        (_, prefix, firstLetter, restOfWord) => {
          return prefix + firstLetter.toUpperCase() + restOfWord.toLowerCase();
        }
      );
    })
    .join('');
};

/**
 * Formata o código do produto para exibição com exatamente um prefixo "#",
 * evitando duplicação ("##") sem alterar o valor salvo no banco.
 */
export const formatProductCode = (code?: string | null): string => {
  const trimmed = (code || '').trim();
  if (!trimmed) return '';
  const withoutLeadingHashes = trimmed.replace(/^#+/, '');
  return withoutLeadingHashes ? `#${withoutLeadingHashes}` : '#';
};


