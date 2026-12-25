import { useSyncExternalStore } from 'react';
import { useTheme } from '@/utils/useTheme';

const subscribeMounted = () => () => {};
const getMountedSnapshot = () => true;
const getMountedServerSnapshot = () => false;

export default function ThemeToggle() {
    const isDark = useTheme();
    const theme = isDark ? 'dark' : 'light';
    const mounted = useSyncExternalStore(subscribeMounted, getMountedSnapshot, getMountedServerSnapshot);

    const applyTheme = (mode: 'light' | 'dark') => {
        const darkMode = mode === 'dark';

        // Safari Repaint Fix: Disable transitions briefly
        document.documentElement.classList.add('theme-transition-disable');
        document.documentElement.classList.toggle('dark', darkMode);

        // Update theme-color meta tag
        const themeColor = darkMode ? '#0a0a0a' : '#ffffff';
        let metaThemeColor = document.querySelector('meta[name="theme-color"]') as HTMLMetaElement | null;

        if (!metaThemeColor) {
            metaThemeColor = document.createElement('meta');
            metaThemeColor.name = 'theme-color';
            document.head.appendChild(metaThemeColor);
        }
        metaThemeColor.setAttribute('content', themeColor);

        // Force repaint
        if (document.body) {
            window.getComputedStyle(document.body).backgroundColor;
        }

        // Re-enable transitions
        setTimeout(() => {
            document.documentElement.classList.remove('theme-transition-disable');
        }, 0);
    };

    const toggleTheme = () => {
        const newTheme = theme === 'dark' ? 'light' : 'dark';
        localStorage.setItem('theme', newTheme);
        applyTheme(newTheme);
    };

    if (!mounted) {
        return <div className="w-5 h-5" />;
    }

    return (
        <button
            onClick={toggleTheme}
            className="relative inline-flex h-5 w-5 items-center justify-center cursor-pointer"
            aria-label="Toggle theme"
        >
            <svg
                className={`h-5 w-5 text-primary-text dark:text-white absolute transition-all duration-200 ${
                    theme === 'dark'
                        ? 'opacity-100 rotate-0 scale-100'
                        : 'opacity-0 -rotate-90 scale-50 pointer-events-none'
                }`}
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
            >
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2" />
                <path d="M12 20v2" />
                <path d="m4.93 4.93 1.41 1.41" />
                <path d="m17.66 17.66 1.41 1.41" />
                <path d="M2 12h2" />
                <path d="M20 12h2" />
                <path d="m6.34 17.66-1.41 1.41" />
                <path d="m19.07 4.93-1.41 1.41" />
            </svg>
            <svg
                className={`h-5 w-5 text-accent absolute transition-all duration-200 ${
                    theme === 'light'
                        ? 'opacity-100 rotate-0 scale-100'
                        : 'opacity-0 rotate-90 scale-50 pointer-events-none'
                }`}
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
            >
                <path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" />
            </svg>
        </button>
    );
}
