import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { inferClientModelCapabilities } from '../services/ai';
import {
  AiProviderConfig,
  AiSubTab,
  AiTaskRecord,
  ModelCapabilities,
  StemServiceConfig,
} from '../types/ai';
import { TrackMetadata } from '../types/music';
import {
  fetchProviders,
  fetchStemServices,
  saveBuiltinPreferredModel,
} from '../services/ai/providerManager';
import { useMusic } from './MusicContext';
import { useTaskCenter } from './TaskCenterContext';

interface AiContextValue {
  aiSubTab: AiSubTab;
  setAiSubTab: (tab: AiSubTab) => void;
  openAiCenter: (tab: AiSubTab) => void;

  providers: AiProviderConfig[];
  builtinGeminiAvailable: boolean;
  builtinGeminiReason: string | null;
  defaultProviderId: string | null;
  selectedProviderId: string;
  setSelectedProviderId: (id: string) => void;
  selectedModel: string;
  setSelectedModel: (model: string) => void;
  activeProvider: AiProviderConfig | null;
  activeCapabilities: ModelCapabilities;
  isLoadingProviders: boolean;
  refreshProviders: () => Promise<void>;

  stemServices: StemServiceConfig[];
  activeStemServiceId: string | null;
  activeStemService: StemServiceConfig | null;
  refreshStemServices: () => Promise<void>;

  taskHistory: AiTaskRecord[];
  activeTaskId: string | null;
  beginTask: (params: {
    taskName: string;
    category: AiTaskRecord['category'];
    providerName: string;
    modelName: string;
    track?: TrackMetadata | null;
    trackTitle?: string;
    replayPayload?: AiTaskRecord['replayPayload'];
  }) => { task: AiTaskRecord; signal: AbortSignal };
  updateTask: (id: string, patch: Partial<AiTaskRecord>) => void;
  finishTask: (
    id: string,
    status: AiTaskRecord['status'],
    extra?: Partial<AiTaskRecord>
  ) => void;
  cancelActiveTask: () => void;
  clearTaskHistory: () => Promise<void>;
}

const AiContext = createContext<AiContextValue | null>(null);

export const BUILTIN_GEMINI_PROVIDER_ID = '__builtin_gemini__';

const BUILTIN_MODEL_STORAGE_KEY = 'lumina_builtin_gemini_model';

function readPreferredBuiltinModel(availableModels?: string[]): string {
  try {
    const saved = window.localStorage.getItem(BUILTIN_MODEL_STORAGE_KEY)?.trim() || '';
    if (
      saved &&
      (!availableModels ||
        availableModels.length === 0 ||
        availableModels.includes(saved))
    ) {
      return saved;
    }
  } catch {
    // ignore storage errors
  }
  return 'gemini-4-hydrogen';
}

export const AiProvider: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const { setActivePage } = useMusic();
  const {
    tasks,
    beginAdHocTask,
    updateTask: tcUpdateTask,
    finishTask: tcFinishTask,
    cancelTask,
    clearCompletedOrAllTasks,
  } = useTaskCenter();

  const [aiSubTab, setAiSubTab] = useState<AiSubTab>('assistant');
  const [providers, setProviders] = useState<AiProviderConfig[]>([]);
  const [builtinGeminiAvailable, setBuiltinGeminiAvailable] = useState<boolean>(true);
  const [builtinGeminiReason, setBuiltinGeminiReason] = useState<string | null>(null);
  const [defaultProviderId, setDefaultProviderId] = useState<string | null>(null);
  const [selectedProviderId, setSelectedProviderIdState] = useState<string>('');
  const [selectedModel, setSelectedModelState] = useState<string>(() =>
    readPreferredBuiltinModel()
  );
  const [isLoadingProviders, setIsLoadingProviders] = useState(true);

  const [stemServices, setStemServices] = useState<StemServiceConfig[]>([]);
  const [activeStemServiceId, setActiveStemServiceId] = useState<string | null>(null);

  const [activeAdHocTaskId, setActiveAdHocTaskId] = useState<string | null>(null);
  const activeAdHocIdRef = useRef<string | null>(null);

  const refreshProviders = useCallback(async () => {
    setIsLoadingProviders(true);
    try {
      const data = await fetchProviders();
      const builtinAvail = data.builtinGeminiAvailable ?? true;
      setBuiltinGeminiAvailable(builtinAvail);
      setBuiltinGeminiReason(data.builtinGeminiReason ?? null);

      const defaultEntryFromServer = data.providers.find(
        (p) => p.id === data.defaultProviderId
      );
      const hasHealthyUserDefault = Boolean(
        defaultEntryFromServer &&
          defaultEntryFromServer.enabled &&
          defaultEntryFromServer.hasKey &&
          defaultEntryFromServer.connectionStatus !== 'error'
      );
      const isBuiltinDefault =
        data.defaultProviderId === BUILTIN_GEMINI_PROVIDER_ID ||
        !hasHealthyUserDefault ||
        !data.defaultProviderId;

      const builtinModels =
        data.builtinGeminiModels && data.builtinGeminiModels.length > 0
          ? data.builtinGeminiModels
          : [
              'gemini-4-hydrogen',
              'gemini-3.1-flash-lite',
              '__builtin_auto_ensemble__',
            ];

      const serverBuiltinModel =
        typeof data.builtinPreferredModel === 'string' &&
        data.builtinPreferredModel.trim() &&
        builtinModels.includes(data.builtinPreferredModel.trim())
          ? data.builtinPreferredModel.trim()
          : '';
      const preferredBuiltinModel =
        serverBuiltinModel || readPreferredBuiltinModel(builtinModels);
      try {
        window.localStorage.setItem(BUILTIN_MODEL_STORAGE_KEY, preferredBuiltinModel);
      } catch {
        // ignore storage errors
      }

      const builtinEntry: AiProviderConfig = {
        id: BUILTIN_GEMINI_PROVIDER_ID,
        name: '原生态 Google Gemini（内置免密钥）',
        kind: 'gemini',
        baseUrl: 'https://generativelanguage.googleapis.com',
        model: preferredBuiltinModel,
        availableModels: builtinModels,
        maskedKey: '内置原生态服务',
        hasKey: true,
        isBuiltin: true,
        enabled: true,
        isDefault: isBuiltinDefault,
        timeoutMs: 60000,
        maxRequestsPerDay: 0,
        requestsToday: 0,
        connectionStatus: builtinAvail ? 'connected' : 'error',
        lastError: data.builtinGeminiReason || undefined,
        createdAt: 0,
        updatedAt: 0,
      };

      const mergedProviders: AiProviderConfig[] = [
        builtinEntry,
        ...data.providers.map((p) =>
          isBuiltinDefault ? { ...p, isDefault: false } : p
        ),
      ];

      setProviders(mergedProviders);
      setDefaultProviderId(
        isBuiltinDefault ? BUILTIN_GEMINI_PROVIDER_ID : data.defaultProviderId
      );

      setSelectedProviderIdState((prev) => {
        if (prev && mergedProviders.some((p) => p.id === prev && p.enabled)) {
          return prev;
        }
        if (isBuiltinDefault) {
          return BUILTIN_GEMINI_PROVIDER_ID;
        }
        if (
          defaultEntryFromServer &&
          defaultEntryFromServer.enabled &&
          defaultEntryFromServer.hasKey &&
          defaultEntryFromServer.connectionStatus !== 'error'
        ) {
          return defaultEntryFromServer.id;
        }
        const firstWorkingUser = data.providers.find(
          (p) => p.enabled && p.hasKey && p.connectionStatus !== 'error'
        );
        if (firstWorkingUser) {
          return firstWorkingUser.id;
        }
        return BUILTIN_GEMINI_PROVIDER_ID;
      });
    } catch {
      // keep previous state
    } finally {
      setIsLoadingProviders(false);
    }
  }, []);

  const refreshStemServices = useCallback(async () => {
    try {
      const data = await fetchStemServices();
      setStemServices(data.services);
      setActiveStemServiceId(data.activeStemServiceId);
    } catch {
      // ignore transient error
    }
  }, []);

  useEffect(() => {
    void refreshProviders();
    void refreshStemServices();
  }, [refreshProviders, refreshStemServices]);

  const activeProvider = useMemo(
    () => providers.find((p) => p.id === selectedProviderId) || null,
    [providers, selectedProviderId]
  );

  useEffect(() => {
    if (activeProvider) {
      setSelectedModelState((prev) => {
        if (
          prev &&
          (activeProvider.model === prev ||
            activeProvider.availableModels.includes(prev))
        ) {
          return prev;
        }
        return activeProvider.model;
      });
    } else {
      setSelectedModelState('');
    }
  }, [activeProvider]);

  const setSelectedModel = useCallback(
    (model: string) => {
      setSelectedModelState(model);
      if (selectedProviderId === BUILTIN_GEMINI_PROVIDER_ID && model.trim()) {
        const cleanModel = model.trim();
        try {
          window.localStorage.setItem(BUILTIN_MODEL_STORAGE_KEY, cleanModel);
        } catch {
          // ignore storage errors
        }
        void saveBuiltinPreferredModel(cleanModel).catch(() => {});
        setProviders((prev) =>
          prev.map((p) =>
            p.id === BUILTIN_GEMINI_PROVIDER_ID ? { ...p, model: cleanModel } : p
          )
        );
      }
    },
    [selectedProviderId]
  );

  const setSelectedProviderId = useCallback(
    (id: string) => {
      setSelectedProviderIdState(id);
      const found = providers.find((p) => p.id === id);
      if (found) {
        setSelectedModelState(found.model);
      }
    },
    [providers]
  );

  const activeCapabilities = useMemo<ModelCapabilities>(() => {
    if (!activeProvider) {
      return {
        textReasoning: false,
        lyricsProcessing: false,
        dspPlanning: false,
        audioInputAnalysis: false,
        stemSeparation: false,
        note: '尚未配置可用 AI 服务商',
      };
    }
    return inferClientModelCapabilities(
      activeProvider.kind,
      selectedModel || activeProvider.model
    );
  }, [activeProvider, selectedModel]);

  const activeStemService = useMemo(
    () => stemServices.find((s) => s.id === activeStemServiceId) || null,
    [stemServices, activeStemServiceId]
  );

  const openAiCenter = useCallback(
    (tab: AiSubTab) => {
      setAiSubTab(tab);
      setActivePage('ai');
    },
    [setActivePage]
  );

  const beginTask = useCallback(
    (params: {
      taskName: string;
      category: AiTaskRecord['category'];
      providerName: string;
      modelName: string;
      track?: TrackMetadata | null;
      trackTitle?: string;
      replayPayload?: AiTaskRecord['replayPayload'];
    }) => {
      const res = beginAdHocTask(params);
      activeAdHocIdRef.current = res.task.id;
      setActiveAdHocTaskId(res.task.id);
      return res;
    },
    [beginAdHocTask]
  );

  const updateTask = useCallback(
    (id: string, patch: Partial<AiTaskRecord>) => {
      tcUpdateTask(id, patch);
    },
    [tcUpdateTask]
  );

  const finishTask = useCallback(
    (
      id: string,
      status: AiTaskRecord['status'],
      extra?: Partial<AiTaskRecord>
    ) => {
      if (activeAdHocIdRef.current === id) {
        activeAdHocIdRef.current = null;
        setActiveAdHocTaskId(null);
      }
      tcFinishTask(id, status, extra);
    },
    [tcFinishTask]
  );

  const cancelActiveTask = useCallback(() => {
    const id = activeAdHocIdRef.current;
    if (id) {
      activeAdHocIdRef.current = null;
      setActiveAdHocTaskId(null);
      void cancelTask(id);
    }
  }, [cancelTask]);

  return (
    <AiContext.Provider
      value={{
        aiSubTab,
        setAiSubTab,
        openAiCenter,
        providers,
        builtinGeminiAvailable,
        builtinGeminiReason,
        defaultProviderId,
        selectedProviderId,
        setSelectedProviderId,
        selectedModel,
        setSelectedModel,
        activeProvider,
        activeCapabilities,
        isLoadingProviders,
        refreshProviders,
        stemServices,
        activeStemServiceId,
        activeStemService,
        refreshStemServices,
        taskHistory: tasks,
        activeTaskId: activeAdHocTaskId,
        beginTask,
        updateTask,
        finishTask,
        cancelActiveTask,
        clearTaskHistory: clearCompletedOrAllTasks,
      }}
    >
      {children}
    </AiContext.Provider>
  );
};

export function useAi(): AiContextValue {
  const ctx = useContext(AiContext);
  if (!ctx) throw new Error('useAi must be used within AiProvider');
  return ctx;
}
