import React, { useRef, useState, useEffect, useCallback, useMemo } from 'react';

export interface VirtualWindow {
  startRow: number;
  endRow: number;
  topOffset: number;
  totalHeight: number;
}

export function computeVirtualWindow(
  rowOffsets: number[],
  totalHeight: number,
  visibleTop: number,
  visibleBottom: number,
  overscanRows = 4
): VirtualWindow {
  const rowCount = Math.max(0, rowOffsets.length - 1);
  if (rowCount === 0) {
    return { startRow: 0, endRow: -1, topOffset: 0, totalHeight: 0 };
  }

  // Binary search first row whose bottom > visibleTop
  let lo = 0;
  let hi = rowCount - 1;
  let firstVisible = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rowOffsets[mid + 1] > visibleTop) {
      firstVisible = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  // Binary search last row whose top < visibleBottom
  lo = firstVisible;
  hi = rowCount - 1;
  let lastVisible = firstVisible;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rowOffsets[mid] < visibleBottom) {
      lastVisible = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const startRow = Math.max(0, firstVisible - overscanRows);
  const endRow = Math.min(rowCount - 1, lastVisible + overscanRows);
  return {
    startRow,
    endRow,
    topOffset: rowOffsets[startRow] || 0,
    totalHeight,
  };
}

export interface VirtualizedProductListProps<T> {
  items: T[];
  getItemKey: (item: T) => string;
  renderItem: (item: T, index: number) => React.ReactNode;
  scrollMode: 'window' | 'container';
  scrollContainerRef?: React.RefObject<HTMLElement | null>;
  layout?: 'list' | 'grid';
  estimatedRowHeight?: number;
  rowGap?: number;
  overscanRows?: number;
  className?: string;
  rowClassName?: string;
  divideList?: boolean;
}

function getResponsiveGridColumns(width: number): number {
  if (width >= 1024) return 6;
  if (width >= 640) return 3;
  return 2;
}

export function VirtualizedProductList<T>({
  items,
  getItemKey,
  renderItem,
  scrollMode,
  scrollContainerRef,
  layout = 'list',
  estimatedRowHeight = 84,
  rowGap = 0,
  overscanRows = 4,
  className = '',
  rowClassName = '',
  divideList = false,
}: VirtualizedProductListProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const measuredHeightsRef = useRef<Map<number, number>>(new Map());
  const [measureVersion, setMeasureVersion] = useState(0);
  const [columns, setColumns] = useState<number>(() => {
    if (layout === 'list') return 1;
    if (typeof window !== 'undefined') return getResponsiveGridColumns(window.innerWidth);
    return 2;
  });

  // Track responsive columns via ResizeObserver
  useEffect(() => {
    if (layout === 'list') {
      setColumns(1);
      return;
    }

    const updateCols = () => {
      const w =
        typeof window !== 'undefined'
          ? window.innerWidth
          : containerRef.current?.clientWidth || 1024;
      const nextCols = getResponsiveGridColumns(w);
      setColumns((prev) => {
        if (prev !== nextCols) {
          measuredHeightsRef.current.clear();
        }
        return nextCols;
      });
    };

    updateCols();
    window.addEventListener('resize', updateCols);
    return () => window.removeEventListener('resize', updateCols);
  }, [layout]);

  const rows = useMemo(() => {
    const chunked: T[][] = [];
    for (let i = 0; i < items.length; i += columns) {
      chunked.push(items.slice(i, i + columns));
    }
    return chunked;
  }, [items, columns]);

  // Reset cached row measurements if item list shrinks/replaces dramatically
  useEffect(() => {
    if (rows.length === 0) {
      measuredHeightsRef.current.clear();
    } else {
      for (const key of measuredHeightsRef.current.keys()) {
        if (key >= rows.length) {
          measuredHeightsRef.current.delete(key);
        }
      }
    }
  }, [rows.length]);

  const { rowOffsets, totalHeight } = useMemo(() => {
    const offsets = new Array<number>(rows.length + 1);
    offsets[0] = 0;
    for (let r = 0; r < rows.length; r++) {
      const h = measuredHeightsRef.current.get(r) ?? estimatedRowHeight;
      offsets[r + 1] = offsets[r] + h + (r < rows.length - 1 ? rowGap : 0);
    }
    return {
      rowOffsets: offsets,
      totalHeight: offsets[rows.length] || 0,
    };
  }, [rows.length, estimatedRowHeight, rowGap, measureVersion]);

  const [windowRange, setWindowRange] = useState<{ startRow: number; endRow: number }>({
    startRow: 0,
    endRow: Math.min(rows.length - 1, 14),
  });

  const recalcWindow = useCallback(() => {
    const listEl = containerRef.current;
    if (!listEl || rows.length === 0) {
      setWindowRange((prev) =>
        prev.startRow === 0 && prev.endRow === -1 ? prev : { startRow: 0, endRow: -1 }
      );
      return;
    }

    const listRect = listEl.getBoundingClientRect();
    let visibleTop = 0;
    let visibleBottom = 800;

    if (scrollMode === 'container' && scrollContainerRef?.current) {
      const scRect = scrollContainerRef.current.getBoundingClientRect();
      visibleTop = scRect.top - listRect.top;
      visibleBottom = scRect.bottom - listRect.top;
    } else {
      visibleTop = -listRect.top;
      visibleBottom = (typeof window !== 'undefined' ? window.innerHeight : 800) - listRect.top;
    }

    const computed = computeVirtualWindow(
      rowOffsets,
      totalHeight,
      visibleTop,
      visibleBottom,
      overscanRows
    );

    setWindowRange((prev) =>
      prev.startRow === computed.startRow && prev.endRow === computed.endRow
        ? prev
        : { startRow: computed.startRow, endRow: computed.endRow }
    );
  }, [rows.length, rowOffsets, totalHeight, scrollMode, scrollContainerRef, overscanRows]);

  useEffect(() => {
    recalcWindow();
  }, [recalcWindow, items]);

  useEffect(() => {
    let rafId: number | null = null;
    const onScrollOrResize = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        recalcWindow();
      });
    };

    const target: EventTarget =
      scrollMode === 'container' && scrollContainerRef?.current
        ? scrollContainerRef.current
        : window;

    target.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.addEventListener('resize', onScrollOrResize, { passive: true });

    return () => {
      target.removeEventListener('scroll', onScrollOrResize);
      window.removeEventListener('resize', onScrollOrResize);
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [scrollMode, scrollContainerRef, recalcWindow]);

  const handleMeasureRow = useCallback((rowIndex: number, height: number) => {
    if (height <= 0) return;
    const prev = measuredHeightsRef.current.get(rowIndex);
    if (prev === undefined || Math.abs(prev - height) > 1.5) {
      measuredHeightsRef.current.set(rowIndex, height);
      setMeasureVersion((v) => v + 1);
    }
  }, []);

  const safeStart = Math.max(0, Math.min(windowRange.startRow, Math.max(0, rows.length - 1)));
  const safeEnd = Math.max(-1, Math.min(windowRange.endRow, rows.length - 1));
  const topOffset = rowOffsets[safeStart] || 0;
  const visibleRows = safeEnd >= safeStart ? rows.slice(safeStart, safeEnd + 1) : [];

  return (
    <div
      ref={containerRef}
      className={`relative w-full ${className}`}
      style={{
        height: totalHeight > 0 ? `${totalHeight}px` : undefined,
        overflowAnchor: 'none',
      }}
    >
      <div
        className={`absolute left-0 right-0 top-0 ${
          divideList && layout === 'list' ? 'divide-y divide-slate-100 dark:divide-slate-800' : ''
        }`}
        style={{
          transform: `translate3d(0, ${topOffset}px, 0)`,
        }}
      >
        {visibleRows.map((rowItems, localIdx) => {
          const rowIndex = safeStart + localIdx;
          const isLastRow = rowIndex === rows.length - 1;
          const rowKey = layout === 'grid' ? `vrow-${rowIndex}` : getItemKey(rowItems[0]);

          return (
            <MeasuredRow
              key={rowKey}
              rowIndex={rowIndex}
              onMeasure={handleMeasureRow}
              className={
                layout === 'grid' ? `grid gap-2.5 sm:gap-3 ${rowClassName}` : rowClassName
              }
              style={{
                gridTemplateColumns:
                  layout === 'grid' ? `repeat(${columns}, minmax(0, 1fr))` : undefined,
                marginBottom: !isLastRow && rowGap > 0 ? `${rowGap}px` : undefined,
              }}
            >
              {layout === 'grid'
                ? rowItems.map((item, colIdx) => (
                    <React.Fragment key={getItemKey(item)}>
                      {renderItem(item, rowIndex * columns + colIdx)}
                    </React.Fragment>
                  ))
                : renderItem(rowItems[0], rowIndex)}
            </MeasuredRow>
          );
        })}
      </div>
    </div>
  );
}

interface MeasuredRowProps {
  rowIndex: number;
  onMeasure: (rowIndex: number, height: number) => void;
  className?: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}

const MeasuredRow: React.FC<MeasuredRowProps> = ({
  rowIndex,
  onMeasure,
  className,
  style,
  children,
}) => {
  const rowRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = rowRef.current;
    if (!el) return;

    const measure = () => {
      const h = el.getBoundingClientRect().height;
      if (h > 0) onMeasure(rowIndex, h);
    };

    measure();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(measure);
      ro.observe(el);
      return () => ro.disconnect();
    }
  }, [rowIndex, onMeasure]);

  return (
    <div ref={rowRef} className={className} style={style}>
      {children}
    </div>
  );
};
