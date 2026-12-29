import { AuthProvider } from './context/AuthContext.tsx';
import { WorkspaceProvider } from './context/WorkspaceContext.tsx';
import { AppRouter } from './routes/AppRouter.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { IntroSplash } from './components/IntroSplash.tsx';

export default function App() {
  return (
    <ErrorBoundary>
      <AuthProvider>
        <WorkspaceProvider>
          <IntroSplash />
          <AppRouter />
        </WorkspaceProvider>
      </AuthProvider>
    </ErrorBoundary>
  );
}
