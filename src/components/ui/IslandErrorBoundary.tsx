import React from 'react';

interface ErrorBoundaryProps {
    children: React.ReactNode;
    fallback?: React.ReactNode;
}

interface ErrorBoundaryState {
    hasError: boolean;
    error: Error | null;
}

/**
 * Generic Error Boundary for React Islands.
 * Prevents individual island crashes from blanking the page section.
 */
export default class IslandErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
    constructor(props: ErrorBoundaryProps) {
        super(props);
        this.state = { hasError: false, error: null };
    }

    static getDerivedStateFromError(error: Error): ErrorBoundaryState {
        return { hasError: true, error };
    }

    componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
        console.error('[Island Error Boundary]', error, errorInfo);
    }

    render() {
        if (this.state.hasError) {
            return (
                this.props.fallback || (
                    <div className="text-sm text-secondary-text/60 font-mono p-4 text-center">
                        <p>组件加载失败</p>
                        <button
                            onClick={() => this.setState({ hasError: false, error: null })}
                            className="mt-2 text-xs underline opacity-60 hover:opacity-100 transition-opacity cursor-pointer"
                        >
                            重试
                        </button>
                    </div>
                )
            );
        }

        return this.props.children;
    }
}
