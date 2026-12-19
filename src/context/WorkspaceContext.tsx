import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useLocation } from 'react-router-dom';
import type { SpaceKind } from '../shared/types.ts';
import type { ModalKind } from '../components/SpaceModals.tsx';
import { useWorkspaceController } from '../hooks/useWorkspaceController.ts';
import { ROUTES } from '../routes/routes.config.ts';

type ControllerResult = ReturnType<typeof useWorkspaceController>;

export interface WorkspaceContextValue extends ControllerResult {
  spaceKind: SpaceKind;
  darkMode: boolean;
  setDarkMode: React.Dispatch<React.SetStateAction<boolean>>;
  hideBalances: boolean;
  setHideBalances: React.Dispatch<React.SetStateAction<boolean>>;
  toggleHideBalances: () => void;
  modal: ModalKind;
  setModal: React.Dispatch<React.SetStateAction<ModalKind>>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export const WorkspaceProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { pathname } = useLocation();
  const isBusinessPath = pathname.startsWith(ROUTES.BUSINESS.ROOT);
  const spaceKind: SpaceKind = isBusinessPath ? 'BUSINESS' : 'PERSONAL';
  const businessSegments = isBusinessPath
    ? pathname.slice(ROUTES.BUSINESS.ROOT.length).split('/').filter(Boolean)
    : [];
  const activeRouteBusinessId = businessSegments[0]
    ? decodeURIComponent(businessSegments[0])
    : null;

  // Instance unique du contrôleur métier partagée dans toute l'application
  const controller = useWorkspaceController(spaceKind, activeRouteBusinessId);

  const [darkMode, setDarkMode] = useState(false);
  const [hideBalances, setHideBalances] = useState(false);
  const [modal, setModal] = useState<ModalKind>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  const toggleHideBalances = useCallback(() => {
    setHideBalances((prev) => !prev);
  }, []);

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      ...controller,
      spaceKind,
      darkMode,
      setDarkMode,
      hideBalances,
      setHideBalances,
      toggleHideBalances,
      modal,
      setModal,
    }),
    [controller, spaceKind, darkMode, hideBalances, toggleHideBalances, modal]
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
};

export function useWorkspaceContext(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error('useWorkspaceContext must be used inside WorkspaceProvider');
  }
  return ctx;
}
