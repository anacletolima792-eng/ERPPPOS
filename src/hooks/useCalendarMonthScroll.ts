import { useEffect, useRef, useState } from 'react';

export type CalendarScrollDirection = 'up' | 'down' | null;

interface UseCalendarMonthScrollOptions {
  isOpen: boolean;
  isDisabled?: boolean;
  onPrevMonth: () => void;
  onNextMonth: () => void;
}

const WHEEL_THRESHOLD = 24;
const WHEEL_COOLDOWN_MS = 240;
const WHEEL_RESET_MS = 150;

const TOUCH_SWIPE_THRESHOLD = 38;
const TOUCH_COOLDOWN_MS = 280;

export function useCalendarMonthScroll<T extends HTMLElement = HTMLDivElement>({
  isOpen,
  isDisabled = false,
  onPrevMonth,
  onNextMonth,
}: UseCalendarMonthScrollOptions) {
  const scrollAreaRef = useRef<T | null>(null);
  const [slideDirection, setSlideDirection] = useState<CalendarScrollDirection>(null);

  const onPrevRef = useRef(onPrevMonth);
  const onNextRef = useRef(onNextMonth);
  const isDisabledRef = useRef(isDisabled);

  onPrevRef.current = onPrevMonth;
  onNextRef.current = onNextMonth;
  isDisabledRef.current = isDisabled;

  const triggerPrev = () => {
    setSlideDirection('up');
    onPrevRef.current();
  };

  const triggerNext = () => {
    setSlideDirection('down');
    onNextRef.current();
  };

  useEffect(() => {
    if (!isOpen) {
      setSlideDirection(null);
      return;
    }

    const el = scrollAreaRef.current;
    if (!el) return;

    let wheelAccumulator = 0;
    let lastWheelTrigger = 0;
    let wheelResetTimer: number | null = null;

    let touchStartX = 0;
    let touchStartY = 0;
    let lastTouchTrigger = 0;
    let isTrackingTouch = false;

    const isInsideDropdown = (target: EventTarget | null): boolean => {
      if (!(target instanceof Element)) return false;
      return Boolean(target.closest('[data-month-dropdown="true"]'));
    };

    const handleWheel = (e: WheelEvent) => {
      if (isDisabledRef.current || isInsideDropdown(e.target)) return;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      if (Math.abs(e.deltaY) < 4) return;

      e.preventDefault();
      e.stopPropagation();

      const now = Date.now();
      if (now - lastWheelTrigger < WHEEL_COOLDOWN_MS) {
        return;
      }

      if (wheelAccumulator !== 0 && Math.sign(e.deltaY) !== Math.sign(wheelAccumulator)) {
        wheelAccumulator = 0;
      }

      wheelAccumulator += e.deltaY;

      if (wheelResetTimer !== null) {
        window.clearTimeout(wheelResetTimer);
      }
      wheelResetTimer = window.setTimeout(() => {
        wheelAccumulator = 0;
        wheelResetTimer = null;
      }, WHEEL_RESET_MS);

      if (Math.abs(wheelAccumulator) >= WHEEL_THRESHOLD) {
        const direction = wheelAccumulator > 0 ? 'next' : 'prev';
        wheelAccumulator = 0;
        lastWheelTrigger = now;

        if (wheelResetTimer !== null) {
          window.clearTimeout(wheelResetTimer);
          wheelResetTimer = null;
        }

        if (direction === 'next') {
          triggerNext();
        } else {
          triggerPrev();
        }
      }
    };

    const handleTouchStart = (e: TouchEvent) => {
      if (isDisabledRef.current || isInsideDropdown(e.target)) return;
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      touchStartX = touch.clientX;
      touchStartY = touch.clientY;
      isTrackingTouch = true;
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!isTrackingTouch || isDisabledRef.current || isInsideDropdown(e.target)) return;
      if (e.touches.length !== 1) return;

      const touch = e.touches[0];
      const dx = touch.clientX - touchStartX;
      const dy = touchStartY - touch.clientY; // positive when dragging finger UP (scroll down -> next month)

      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 8) {
        e.preventDefault();
      } else {
        return;
      }

      const now = Date.now();
      if (now - lastTouchTrigger < TOUCH_COOLDOWN_MS) return;

      if (Math.abs(dy) >= TOUCH_SWIPE_THRESHOLD) {
        lastTouchTrigger = now;
        touchStartY = touch.clientY;
        touchStartX = touch.clientX;

        if (dy > 0) {
          triggerNext();
        } else {
          triggerPrev();
        }
      }
    };

    const handleTouchEnd = () => {
      isTrackingTouch = false;
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    el.addEventListener('touchstart', handleTouchStart, { passive: true });
    el.addEventListener('touchmove', handleTouchMove, { passive: false });
    el.addEventListener('touchend', handleTouchEnd, { passive: true });
    el.addEventListener('touchcancel', handleTouchEnd, { passive: true });

    return () => {
      if (wheelResetTimer !== null) {
        window.clearTimeout(wheelResetTimer);
      }
      el.removeEventListener('wheel', handleWheel);
      el.removeEventListener('touchstart', handleTouchStart);
      el.removeEventListener('touchmove', handleTouchMove);
      el.removeEventListener('touchend', handleTouchEnd);
      el.removeEventListener('touchcancel', handleTouchEnd);
    };
  }, [isOpen]);

  return {
    scrollAreaRef,
    slideDirection,
    triggerPrev,
    triggerNext,
    animationClass:
      slideDirection === 'down'
        ? 'calendar-slide-down'
        : slideDirection === 'up'
        ? 'calendar-slide-up'
        : '',
  };
}
