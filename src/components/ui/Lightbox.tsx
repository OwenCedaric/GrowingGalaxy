import React, { useEffect, useRef, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import { RiArrowLeftLine, RiArrowRightLine, RiCloseLine } from '@remixicon/react';

export interface LightboxItem {
    url: string;
    alt?: string;
    description?: string;
}

interface LightboxProps {
    isOpen: boolean;
    items: LightboxItem[];
    currentIndex: number;
    fallbackTitle?: string;
    onClose: () => void;
    onIndexChange?: (nextIndex: number) => void;
}

const subscribeEmpty = () => () => {};
const getClientMounted = () => true;
const getServerMounted = () => false;

/**
 * Wraps lightbox frame navigation cleanly within `[0, total - 1]`.
 */
export function wrapLightboxIndex(current: number, delta: number, total: number): number {
    if (total <= 0) return 0;
    return (((current + delta) % total) + total) % total;
}

export default function Lightbox({
    isOpen,
    items,
    currentIndex,
    fallbackTitle = 'Image viewer',
    onClose,
    onIndexChange,
}: LightboxProps) {
    const mounted = useSyncExternalStore(subscribeEmpty, getClientMounted, getServerMounted);
    const dialogRef = useRef<HTMLDivElement>(null);
    const closeButtonRef = useRef<HTMLButtonElement>(null);
    const previousFocusRef = useRef<HTMLElement | null>(null);
    const touchStartRef = useRef<{ x: number; y: number } | null>(null);

    const safeIndex = items.length > 0 ? Math.min(Math.max(0, currentIndex), items.length - 1) : 0;
    const currentItem = items[safeIndex];
    const hasMultiple = items.length > 1 && Boolean(onIndexChange);

    useEffect(() => {
        if (!isOpen || !mounted) return;

        previousFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';

        const frameId = window.requestAnimationFrame(() => {
            closeButtonRef.current?.focus({ preventScroll: true });
        });

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
                return;
            }
            if (e.key === 'ArrowLeft' && hasMultiple && onIndexChange) {
                e.preventDefault();
                onIndexChange(wrapLightboxIndex(safeIndex, -1, items.length));
                return;
            }
            if (e.key === 'ArrowRight' && hasMultiple && onIndexChange) {
                e.preventDefault();
                onIndexChange(wrapLightboxIndex(safeIndex, 1, items.length));
                return;
            }
            if (e.key === 'Tab' && dialogRef.current) {
                const focusables = Array.from(
                    dialogRef.current.querySelectorAll<HTMLElement>(
                        'button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
                    ),
                );
                if (focusables.length === 0) return;
                const first = focusables[0];
                const last = focusables[focusables.length - 1];
                if (e.shiftKey && document.activeElement === first) {
                    e.preventDefault();
                    last.focus();
                } else if (!e.shiftKey && document.activeElement === last) {
                    e.preventDefault();
                    first.focus();
                }
            }
        };

        window.addEventListener('keydown', handleKeyDown);

        return () => {
            window.cancelAnimationFrame(frameId);
            window.removeEventListener('keydown', handleKeyDown);
            document.body.style.overflow = previousOverflow;
            previousFocusRef.current?.focus({ preventScroll: true });
        };
    }, [isOpen, mounted, hasMultiple, items.length, safeIndex, onClose, onIndexChange]);

    if (!mounted) return null;

    const captionText = currentItem?.description?.trim();
    const accessibleLabel = captionText || currentItem?.alt || fallbackTitle;

    return createPortal(
        <MotionConfig reducedMotion="user">
            <AnimatePresence>
                {isOpen && currentItem && (
                    <motion.div
                        ref={dialogRef}
                        role="dialog"
                        aria-modal="true"
                        aria-label={accessibleLabel}
                        initial={{ opacity: 0 }}
                        animate={{ opacity: 1 }}
                        exit={{ opacity: 0 }}
                        transition={{ duration: 0.18 }}
                        className="fixed inset-0 z-[100] flex items-center justify-center bg-white/95 dark:bg-black/95 backdrop-blur-xl p-4 sm:p-8"
                        onClick={onClose}
                        onTouchStart={(e) => {
                            if (e.touches.length === 1) {
                                touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
                            }
                        }}
                        onTouchEnd={(e) => {
                            if (
                                !hasMultiple ||
                                !onIndexChange ||
                                !touchStartRef.current ||
                                e.changedTouches.length !== 1
                            ) {
                                touchStartRef.current = null;
                                return;
                            }
                            const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
                            const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
                            touchStartRef.current = null;
                            if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.2) {
                                onIndexChange(wrapLightboxIndex(safeIndex, dx < 0 ? 1 : -1, items.length));
                            }
                        }}
                    >
                        {/* Top Controls Bar */}
                        <div
                            className="absolute top-0 left-0 right-0 p-5 sm:p-7 flex items-center justify-between z-20 font-mono text-xs text-black/70 dark:text-white/75 select-none"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <div className="flex items-center gap-2">
                                <span className="w-1.5 h-1.5 rounded-full bg-black/50 dark:bg-white/50" />
                                <span className="tabular-nums">
                                    {String(safeIndex + 1).padStart(2, '0')} / {String(items.length).padStart(2, '0')}
                                </span>
                            </div>

                            <button
                                ref={closeButtonRef}
                                type="button"
                                onClick={onClose}
                                className="p-2 -mr-2 rounded-full text-black/70 hover:text-black dark:text-white/75 dark:hover:text-white hover:bg-black/5 dark:hover:bg-white/10 transition-colors cursor-pointer"
                                aria-label="Close Lightbox"
                            >
                                <RiCloseLine className="w-5 h-5" />
                            </button>
                        </div>

                        {/* Navigation Arrows */}
                        {hasMultiple && onIndexChange && (
                            <>
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onIndexChange(wrapLightboxIndex(safeIndex, -1, items.length));
                                    }}
                                    className="cursor-pointer absolute left-3 sm:left-8 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/20 text-black/80 hover:text-black dark:text-white/80 dark:hover:text-white transition-colors z-20 backdrop-blur-sm"
                                    aria-label="Previous Image"
                                >
                                    <RiArrowLeftLine className="w-5 h-5" />
                                </button>

                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        onIndexChange(wrapLightboxIndex(safeIndex, 1, items.length));
                                    }}
                                    className="cursor-pointer absolute right-3 sm:right-8 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-black/5 hover:bg-black/10 dark:bg-white/10 dark:hover:bg-white/20 text-black/80 hover:text-black dark:text-white/80 dark:hover:text-white transition-colors z-20 backdrop-blur-sm"
                                    aria-label="Next Image"
                                >
                                    <RiArrowRightLine className="w-5 h-5" />
                                </button>
                            </>
                        )}

                        {/* Main Image + Caption */}
                        <div
                            className="relative max-w-full max-h-[88vh] flex flex-col items-center justify-center gap-4"
                            onClick={(e) => e.stopPropagation()}
                        >
                            <AnimatePresence mode="wait">
                                <motion.img
                                    key={`lightbox-${safeIndex}-${currentItem.url}`}
                                    src={currentItem.url}
                                    alt={currentItem.alt || fallbackTitle}
                                    initial={{ opacity: 0, scale: 0.98 }}
                                    animate={{ opacity: 1, scale: 1 }}
                                    exit={{ opacity: 0, scale: 0.98 }}
                                    transition={{ duration: 0.15 }}
                                    referrerPolicy="no-referrer"
                                    className="max-w-[92vw] max-h-[78vh] w-auto h-auto object-contain select-none rounded-lg shadow-2xl shadow-black/10 dark:shadow-none"
                                />
                            </AnimatePresence>

                            {captionText && (
                                <p className="max-w-2xl text-center text-xs sm:text-sm font-sans font-light text-primary-text/90 dark:text-zinc-200 px-4 py-1.5 rounded-full bg-black/[0.04] dark:bg-white/[0.08] border border-black/[0.06] dark:border-white/10">
                                    {captionText}
                                </p>
                            )}
                        </div>
                    </motion.div>
                )}
            </AnimatePresence>
        </MotionConfig>,
        document.body,
    );
}
