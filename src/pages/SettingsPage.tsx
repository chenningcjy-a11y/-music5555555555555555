import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock,
  Database,
  Download,
  Droplets,
  KeyRound,
  Lock,
  Maximize2,
  Monitor,
  Palette,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Sparkles,
  Trash2,
  Type,
  Upload,
  Waves,
} from 'lucide-react';
import { StorageManagerPanel } from '../components/settings/StorageManagerPanel';
import { LiquidGlassButton } from '../components/ui/LiquidGlassButton';
import { useAi } from '../context/AiContext';
import { useConfirmDialog } from '../context/ConfirmDialogContext';
import { useMusic } from '../context/MusicContext';
import { useTaskCenter } from '../context/TaskCenterContext';
import {
  AUDIO_ONLY_BACKUP_OPTIONS,
  BackupLocalInventory,
  DEFAULT_BACKUP_EXPORT_OPTIONS,
  ExportedBackupVolume,
  exportLuminaBackup,
  ExportVolumeMode,
  FileSystemFileHandleLike,
  getBackupLocalInventory,
  importLuminaBackupFiles,
  InspectedBackupBatch,
  inspectLuminaBackupFiles,
  LIGHTWEIGHT_BACKUP_OPTIONS,
  MV_TIMELINE_ONLY_BACKUP_OPTIONS,
  SAFE_BROWSER_VOLUME_BYTES,
} from '../services/backupService';
import {
  getStorageEstimate,
  requestPersistentStorage,
  StorageEstimateInfo,
  TARGET_APP_QUOTA_BYTES,
} from '../services/storage';
import {
  AnimationIntensity,
  BackupSelectionOptions,
  FontPresetId,
  ThemePresetId,
} from '../types/music';
import {
  DEFAULT_PERSONALIZATION,
  formatFileSize,
  LYRIC_JUMP_STYLE_OPTIONS,
} from '../utils/constants';

const THEME_OPTIONS: {
  id: ThemePresetId;
  name: string;
  desc: string;
  swatch: string;
}[] = [
  {
    id: 'adaptive',
    name: '智能封面流彩',
    desc: '自动提取当前专辑封面主色，同步液态波浪与动态光环',
    swatch: 'linear-gradient(135deg, #e8437f, #8b3dff)',
  },
  {
    id: 'burgundy',
    name: '深酒红绯色',
    desc: '经典沉浸式酒红、玫瑰粉与暗紫罗兰氛围',
    swatch: 'linear-gradient(135deg, #e8437f, #58122f)',
  },
  {
    id: 'violet',
    name: '暗夜紫罗兰',
    desc: '高雅深紫与霓虹洋红视觉层次',
    swatch: 'linear-gradient(135deg, #a855f7, #ec4899)',
  },
  {
    id: 'emerald',
    name: '翡翠极光',
    desc: '静谧青绿与深海微光渐层',
    swatch: 'linear-gradient(135deg, #10b981, #06b6d4)',
  },
];

const FONT_OPTIONS: {
  id: FontPresetId;
  name: string;
  sample: string;
  desc: string;
  fontClass: string;
}[] = [
  {
    id: 'modern',
    name: '现代极简 (Plus Jakarta Sans)',
    sample: 'Lumina Music Experience 01234',
    desc: '线条优雅、几何感强、极具科技感与现代流线美感',
    fontClass: 'font-sans-modern',
  },
  {
    id: 'editorial',
    name: '典雅衬线 (Fraunces & Lora)',
    sample: 'Serif Masterpiece 艺术典藏',
    desc: '具有高级音乐杂志与黑胶艺术封面质感的经典衬线字体',
    fontClass: 'font-serif-editorial',
  },
  {
    id: 'rounded',
    name: '圆润亲和 (Outfit & DM Sans)',
    sample: 'Smooth Harmonic Vibe 柔和律动',
    desc: '温暖柔和、无压力的圆润现代无衬线风格',
    fontClass: 'font-sans-rounded',
  },
  {
    id: 'mono',
    name: '科技数码 (JetBrains Mono)',
    sample: 'Digital Hi-Fi Audio 24-bit/96kHz',
    desc: '专业录音室与高保真发烧友风格的沉浸数码等宽字体',
    fontClass: 'font-mono-audiophile',
  },
  {
    id: 'classic',
    name: '系统经典 (System Sans-Serif)',
    sample: 'Standard Native Pro 标准中文',
    desc: '原生高可读性系统无衬线字体，兼顾全语系极致渲染',
    fontClass: 'font-sans-classic',
  },
];

export const SettingsPage: React.FC = () => {
  const {
    personalization,
    updatePersonalization,
    audioSettings,
    updateAudioSettings,
    activePalette,
    tracks,
    savedAudioPresets,
    pendingMvTimelines,
    removePendingMvTimeline,
    resetLibrary,
    reloadAllLibraryData,
    showLyricsInPlayer,
    setShowLyricsInPlayer,
    setActivePage,
    showToast,
  } = useMusic();
  const {
    activeProvider,
    activeStemService,
    openAiCenter,
    refreshProviders,
    refreshStemServices,
  } = useAi();
  const { reloadTasksFromStorage } = useTaskCenter();
  const { confirmDanger } = useConfirmDialog();

  const [storageInfo, setStorageInfo] = useState<StorageEstimateInfo>({
    usageBytes: 0,
    quotaBytes: TARGET_APP_QUOTA_BYTES,
    browserQuotaBytes: 0,
    targetQuotaBytes: TARGET_APP_QUOTA_BYTES,
    persisted: false,
  });
  const [inventory, setInventory] = useState<BackupLocalInventory | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [openAccordions, setOpenAccordions] = useState<Record<string, boolean>>({
    visualizer: true,
  });
  const toggleAccordion = useCallback((key: string) => {
    setOpenAccordions((prev) => ({ ...prev, [key]: !prev[key] }));
  }, []);
  const [backupProgress, setBackupProgress] = useState<string | null>(null);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [activeBackupPanel, setActiveBackupPanel] = useState<'none' | 'export' | 'import'>('none');
  const [exportOptions, setExportOptions] = useState<BackupSelectionOptions>({
    ...DEFAULT_BACKUP_EXPORT_OPTIONS,
  });
  const [aiExportPassphrase, setAiExportPassphrase] = useState('');
  const [exportVolumeMode, setExportVolumeMode] = useState<ExportVolumeMode>('auto');
  const [readyVolumes, setReadyVolumes] = useState<
    Array<ExportedBackupVolume & { downloaded: boolean }>
  >([]);
  const [inspectedBatch, setInspectedBatch] = useState<InspectedBackupBatch | null>(null);
  const [importOptions, setImportOptions] = useState<BackupSelectionOptions>({
    ...DEFAULT_BACKUP_EXPORT_OPTIONS,
  });
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [aiImportPassphrase, setAiImportPassphrase] = useState('');
  const [showPendingMvList, setShowPendingMvList] = useState(false);
  const [lyricPreviewTick, setLyricPreviewTick] = useState(0);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const activeExportUrlsRef = useRef<string[]>([]);

  const revokeActiveExportUrls = useCallback(() => {
    for (const url of activeExportUrlsRef.current) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    activeExportUrlsRef.current = [];
  }, []);

  useEffect(() => {
    return () => {
      revokeActiveExportUrls();
    };
  }, [revokeActiveExportUrls]);

  const refreshStorage = useCallback(async () => {
    const [est, inv] = await Promise.all([
      getStorageEstimate(),
      getBackupLocalInventory().catch(() => null),
    ]);
    setStorageInfo(est);
    if (inv) setInventory(inv);
  }, []);

  const handleRequestPersistentQuota = async () => {
    const granted = await requestPersistentStorage();
    await refreshStorage();
    if (granted) {
      showToast('已开启浏览器持久化存储保护（应用配额上限 100.0 GB）');
    } else {
      showToast('浏览器暂未授予免清理持久化权限，请安装到桌面或保持空间充足');
    }
  };

  useEffect(() => {
    void refreshStorage();
  }, [tracks.length, pendingMvTimelines.length, savedAudioPresets.length, refreshStorage]);

  const estimatedExportBytes = useMemo(() => {
    if (!inventory) return 0;
    let total = 0;
    if (exportOptions.includeTrackAudio) total += inventory.tracksAudioBytes;
    if (exportOptions.includeMvVideos) total += inventory.mvVideosBytes;
    if (exportOptions.includeStems) total += inventory.stemsBytes;
    // >= 20 MiB uses zero-copy .lumina binary archive (1.0x size, NO +34% Base64 overhead)
    if (total >= 20 * 1024 * 1024) {
      return total + 256 * 1024;
    }
    return Math.round(total * 1.34) + 120 * 1024;
  }, [inventory, exportOptions]);

  const supportsFileSystemPicker =
    typeof window !== 'undefined' &&
    typeof (window as Window & { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function';

  const hasAnyExportSelected = useMemo(
    () => Object.values(exportOptions).some(Boolean),
    [exportOptions]
  );

  const hasAnyImportSelected = useMemo(
    () => Object.values(importOptions).some(Boolean),
    [importOptions]
  );

  const triggerDownloadVolume = useCallback(
    (vol: ExportedBackupVolume) => {
      if (!vol.blob) return;
      const url = URL.createObjectURL(vol.blob);
      activeExportUrlsRef.current.push(url);
      const a = document.createElement('a');
      a.href = url;
      a.download = vol.filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setReadyVolumes((prev) =>
        prev.map((item) =>
          item.index === vol.index ? { ...item, downloaded: true } : item
        )
      );
    },
    []
  );

  const handleConfirmExportBackup = async () => {
    if (!hasAnyExportSelected) {
      showToast('请至少勾选一项要导出的数据');
      return;
    }

    // Call showSaveFilePicker synchronously inside the click gesture before any IndexedDB awaits!
    let pickedHandle: FileSystemFileHandleLike | null = null;
    let effectiveMode: ExportVolumeMode = exportVolumeMode;
    if (exportVolumeMode === 'single-stream' && supportsFileSystemPicker) {
      try {
        const stamp = new Date().toISOString().slice(0, 10);
        const pickerFn = (
          window as unknown as {
            showSaveFilePicker: (opts?: unknown) => Promise<FileSystemFileHandleLike>;
          }
        ).showSaveFilePicker;
        pickedHandle = await pickerFn({
          suggestedName: `lumina-music-backup-${stamp}.lumina`,
          types: [
            {
              description: 'Lumina Music Backup Archive',
              accept: { 'application/octet-stream': ['.lumina'] },
            },
          ],
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          return; // User closed file picker
        }
        // Inside cross-origin iframe / mobile WebView -> seamlessly fall back to safe sharded export
        pickedHandle = null;
        effectiveMode = 'sharded';
        showToast('当前环境限制直接写入磁盘，已自动切换为安全分卷零拷贝导出');
      }
    }

    revokeActiveExportUrls();
    setReadyVolumes([]);
    setBackupBusy(true);
    setBackupNotice(null);
    setBackupProgress('正在初始化零拷贝流式打包...');
    try {
      const result = await exportLuminaBackup(
        exportOptions,
        {
          mode: effectiveMode,
          maxVolumeBytes: SAFE_BROWSER_VOLUME_BYTES,
          diskFileHandle: pickedHandle,
          aiVaultPassphrase: exportOptions.includeAiData
            ? aiExportPassphrase.trim() || undefined
            : undefined,
        },
        (msg) => setBackupProgress(msg)
      );

      setAiExportPassphrase('');

      const aiSuffix = exportOptions.includeAiData
        ? `、${result.manifest.aiProvidersCount} 项 AI 服务配置${
            result.manifest.hasEncryptedAiKeys
              ? `（含 ${result.manifest.aiEncryptedKeysCount ?? 0} 把加密密钥）`
              : ''
          }`
        : '';

      if (result.usedFileSystemStream) {
        const msg = `已通过流式通道完整直写到本地文件（${formatFileSize(
          result.totalBytes
        )}）：${result.manifest.tracksMetaCount} 首曲目（含 ${
          result.manifest.tracksAudioCount
        } 份音频）、${result.manifest.mvTimelinesCount} 条 MV 配置（含 ${
          result.manifest.mvVideosCount
        } 个视频）、${result.manifest.stemsCount} 组分离音轨${aiSuffix}。`;
        setBackupNotice(msg);
        showToast('单文件流式导出完成');
        return;
      }

      const itemsWithState = result.volumes.map((v) => ({
        ...v,
        downloaded: false,
      }));
      setReadyVolumes(itemsWithState);

      if (result.volumes.length === 1 && result.volumes[0].blob) {
        const single = result.volumes[0];
        triggerDownloadVolume(single);
        const msg = `已导出数据包（${formatFileSize(
          result.totalBytes
        )} · ${
          result.formatUsed === 'lumina-binary' ? '.lumina 零拷贝档案' : '.json 轻量包'
        }）：${result.manifest.tracksMetaCount} 首曲目（含 ${
          result.manifest.tracksAudioCount
        } 份音频）、${result.manifest.playlistsCount} 个歌单、${
          result.manifest.mvTimelinesCount
        } 条 MV 配置（含 ${result.manifest.mvVideosCount} 个视频）、${
          result.manifest.stemsCount
        } 组分离音轨${aiSuffix}。`;
        setBackupNotice(msg);
        showToast('数据已成功导出');
      } else {
        // Trigger part 1 automatically; remaining parts appear as instant click cards (avoids Chrome multi-download blocking & memory spikes)
        if (result.volumes[0]?.blob) {
          triggerDownloadVolume(result.volumes[0]);
        }
        const msg = `为防止浏览器在导出 ${formatFileSize(
          result.totalBytes
        )} 大数据时内存崩溃，已安全拆分为 ${
          result.volumes.length
        } 个零拷贝分卷（每卷约 ≤350 MB）。第 1 卷已开始下载，请在下方依次点击保存其余分卷；导入时多选全部 .lumina 分卷即可一键自动还原。`;
        setBackupNotice(msg);
        showToast(`已生成 ${result.volumes.length} 个安全分卷，请依次下载`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '导出备份失败';
      setBackupNotice(msg);
      showToast(msg);
    } finally {
      setBackupBusy(false);
      setBackupProgress(null);
    }
  };

  const handleSelectImportFiles = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const fileList = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (fileList.length === 0) return;
    setBackupBusy(true);
    setBackupNotice(null);
    setBackupProgress(`正在读取 ${fileList.length} 个备份文件清单...`);
    try {
      const inspected = await inspectLuminaBackupFiles(fileList);
      setInspectedBatch(inspected);
      setImportOptions({ ...inspected.availableOptions });
      setActiveBackupPanel('import');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '解析备份文件失败';
      setBackupNotice(msg);
      showToast(msg);
    } finally {
      setBackupBusy(false);
      setBackupProgress(null);
    }
  };

  const handleConfirmImportBackup = async () => {
    if (!inspectedBatch) return;
    if (!hasAnyImportSelected) {
      showToast('请至少勾选一项要导入的数据');
      return;
    }
    if (importMode === 'replace') {
      const ok = await confirmDanger({
        title: '清空所选类别并写入备份',
        message:
          '您选择了「清空所选类别后写入」模式，当前本地已选类别中的旧数据将被彻底清空后再写入备份内容，确定继续吗？',
        detail:
          '如果希望保留现有曲库和设置并与备份包合并，请取消后改选「智能合并与覆盖同项 (推荐)」。',
        confirmLabel: '确认清空并导入',
        tone: 'danger',
      });
      if (!ok) return;
    }
    setBackupBusy(true);
    setBackupNotice(null);
    setBackupProgress('正在零拷贝导入并自动保存...');
    try {
      const summary = await importLuminaBackupFiles(
        inspectedBatch,
        importOptions,
        importMode,
        (msg) => setBackupProgress(msg),
        {
          aiVaultPassphrase: importOptions.includeAiData
            ? aiImportPassphrase.trim() || undefined
            : undefined,
        }
      );
      await reloadAllLibraryData();
      await reloadTasksFromStorage();
      await Promise.all([
        refreshProviders().catch(() => {}),
        refreshStemServices().catch(() => {}),
        refreshStorage(),
      ]);

      const parts: string[] = [];
      if (summary.tracksRestored > 0) {
        parts.push(
          `${summary.tracksRestored} 首曲目${
            summary.trackAudioRestored > 0
              ? `（含 ${summary.trackAudioRestored} 份音频）`
              : '（仅信息/歌词与偏移）'
          }`
        );
      }
      if (summary.playlistsRestored > 0) parts.push(`${summary.playlistsRestored} 个歌单`);
      if (summary.stemsRestored > 0) parts.push(`${summary.stemsRestored} 组分离音轨`);
      if (summary.mvsRestored > 0) {
        parts.push(
          `${summary.mvsRestored} 条 MV 配置${
            summary.mvVideosRestored > 0
              ? `（含 ${summary.mvVideosRestored} 个视频）`
              : summary.mvTimelinesMatchedExisting > 0
              ? `（${summary.mvTimelinesMatchedExisting} 条已直接应用到现有 MV）`
              : ''
          }`
        );
      }
      if (summary.pendingMvsStored > 0) {
        parts.push(
          `${summary.pendingMvsStored} 条未上传视频的 MV 前瞻/后端时间已自动暂存（导入对应 MV 时自动匹配生效）`
        );
      }
      if (summary.audioSettingsRestored || summary.audioPresetsRestored > 0) {
        const presetLabel =
          summary.audioPresetsRestored > 0
            ? `（含 ${summary.audioPresetsRestored} 套音效预设）`
            : '';
        parts.push(`音效与 DSP 调音参数${presetLabel}`);
      }
      if (summary.personalizationRestored) parts.push('个性化外观与播放偏好');
      if (summary.tasksRestored > 0) {
        parts.push(
          `${summary.tasksRestored} 条任务记录${
            summary.tasksNormalizedToResubmit > 0
              ? `（${summary.tasksNormalizedToResubmit} 个原进行中任务已标记重新提交）`
              : ''
          }`
        );
      }
      if (summary.aiProvidersSynced > 0 || summary.aiKeysRestored > 0) {
        parts.push(
          `${summary.aiProvidersSynced} 项 AI 服务配置${
            summary.aiKeysRestored > 0
              ? `（含 ${summary.aiKeysRestored} 把解密还原的 API 密钥）`
              : summary.aiEncryptedKeysSkipped
              ? '（未填解密密码，保留本机已有密钥）'
              : ''
          }`
        );
      }

      const msg =
        parts.length > 0
          ? `已自动保存并恢复：${parts.join('、')}。`
          : '所选数据类别在备份文件中均为空，已完成检查。';
      setBackupNotice(msg);
      setAiImportPassphrase('');
      setInspectedBatch(null);
      setActiveBackupPanel('none');
      showToast('导入完成并已自动保存');
    } catch (err) {
      const msg = err instanceof Error ? err.message : '导入备份失败';
      setBackupNotice(msg);
      showToast(msg);
    } finally {
      setBackupBusy(false);
      setBackupProgress(null);
    }
  };

  const effectiveQuotaBytes = Math.max(
    storageInfo.quotaBytes,
    storageInfo.targetQuotaBytes || TARGET_APP_QUOTA_BYTES
  );
  const usagePct =
    effectiveQuotaBytes > 0
      ? Math.min(100, (storageInfo.usageBytes / effectiveQuotaBytes) * 100)
      : 0;

  return (
    <div className="min-h-full px-4 sm:px-6 lg:px-10 py-6 pb-24 md:pb-12 space-y-6">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-semibold text-white">
          个性化与系统设置
        </h1>
        <p className="text-sm text-white/60 mt-1">
          自定义色彩氛围、界面字体、动态光效、AI 智能中心 API 密钥管理与本地存储配置
        </p>
      </div>

      {/* Settings -> AI Smart Center -> API Service Management */}
      <section className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 p-5 sm:p-6 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div
            className="w-11 h-11 rounded-2xl flex items-center justify-center shrink-0 border border-white/15"
            style={{
              background: `linear-gradient(135deg, ${activePalette.primary}40, ${activePalette.secondary}40)`,
            }}
          >
            <Bot className="w-5 h-5 text-white" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-white">
              AI 智能中心与第三方 API 服务管理
            </h2>
            <p className="text-xs text-white/65 mt-1">
              {activeProvider
                ? `默认服务：${activeProvider.name} (${activeProvider.model || '未选模型'}) · ${
                    activeProvider.hasKey ? '已加密保存密钥' : '未配置密钥'
                  }`
                : '尚未配置第三方 AI 服务'}
              {' · '}
              {activeStemService && activeStemService.enabled
                ? `分离引擎：${activeStemService.name}`
                : '分离引擎未启用'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={() => openAiCenter('providers')}
            className="min-h-[42px] px-4 py-2 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer"
            style={{
              background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
            }}
          >
            <KeyRound className="w-4 h-4" />
            <span>API 服务管理</span>
            <ChevronRight className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => openAiCenter('assistant')}
            className="min-h-[42px] px-4 py-2 rounded-xl bg-white/10 hover:bg-white/16 border border-white/15 text-xs font-medium text-white cursor-pointer"
          >
            打开 AI 助手
          </button>
        </div>
      </section>

      {/* Typography Presets (Collapsible) */}
      <section className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 overflow-hidden">
        <button
          type="button"
          onClick={() => toggleAccordion('font')}
          aria-expanded={Boolean(openAccordions.font)}
          className="w-full p-4 sm:px-6 sm:py-4 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Type className="w-5 h-5 shrink-0" style={{ color: activePalette.primary }} />
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-white">界面优美字体选择</h2>
              <p className="text-xs text-white/50 truncate mt-0.5">
                {personalization.customGlobalFont?.label ||
                  FONT_OPTIONS.find((f) => f.id === personalization.fontPreset)?.name ||
                  '现代几何无衬线'}
              </p>
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-white/60 shrink-0 transition-transform duration-200 ${
              openAccordions.font ? 'rotate-180' : ''
            }`}
          />
        </button>

        {openAccordions.font && (
        <div className="px-5 pb-5 sm:px-6 sm:pb-6 pt-1 space-y-5 border-t border-white/8">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-3">
          <p className="text-xs text-white/55">选择内置字体组合，或前往左侧「字体搜索」加载全网字体</p>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                const ok = await confirmDanger({
                  title: '还原字体为初始原样',
                  message: '确定要将全局字体还原为系统初始默认字体吗？',
                  confirmLabel: '确认还原原样',
                  tone: 'warning',
                });
                if (!ok) return;
                updatePersonalization({
                  fontPreset: DEFAULT_PERSONALIZATION.fontPreset,
                  customGlobalFont: null,
                });
                showToast('已还原为系统初始字体原样');
              }}
              className="min-h-[38px] px-3 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-xs text-white/80 hover:text-white flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>还原原样</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {FONT_OPTIONS.map((f) => {
            const active = (personalization.fontPreset || 'modern') === f.id;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => updatePersonalization({ fontPreset: f.id })}
                className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
                  active
                    ? 'bg-white/[0.12] border-white/35 shadow-lg'
                    : 'bg-white/[0.03] border-white/10 hover:bg-white/[0.06]'
                }`}
              >
                <p className="text-xs font-medium text-white/60 mb-1.5 flex items-center justify-between">
                  <span>{f.name}</span>
                  {active && (
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: activePalette.primary }}
                    />
                  )}
                </p>
                <p
                  className={`text-lg sm:text-xl font-bold text-white mb-2 truncate ${f.fontClass}`}
                >
                  {f.sample}
                </p>
                <p className="text-xs text-white/55 leading-relaxed">{f.desc}</p>
              </button>
            );
          })}
        </div>
        </div>
        )}
      </section>

      {/* Lyric Jump Animation Style Selector (Collapsible) */}
      <section className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 overflow-hidden">
        <button
          type="button"
          onClick={() => toggleAccordion('lyricJump')}
          aria-expanded={Boolean(openAccordions.lyricJump)}
          className="w-full p-4 sm:px-6 sm:py-4 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Sparkles className="w-5 h-5 shrink-0" style={{ color: activePalette.primary }} />
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-white">歌词跳跃动效风格</h2>
              <p className="text-xs text-white/50 truncate mt-0.5">
                {LYRIC_JUMP_STYLE_OPTIONS.find(
                  (o) => o.id === (personalization.lyricJumpStyle || 'silk')
                )?.name || '丝滑流光'}
              </p>
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-white/60 shrink-0 transition-transform duration-200 ${
              openAccordions.lyricJump ? 'rotate-180' : ''
            }`}
          />
        </button>

        {openAccordions.lyricJump && (
        <div className="px-5 pb-5 sm:px-6 sm:pb-6 pt-3 space-y-5 border-t border-white/8">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <p className="text-xs text-white/55">选择歌词切换时的动态过渡效果</p>

          <button
            type="button"
            onClick={() => setLyricPreviewTick((n) => n + 1)}
            className="min-h-[36px] px-3.5 py-1.5 rounded-xl bg-white/[0.07] hover:bg-white/[0.14] border border-white/12 text-xs font-medium text-white/90 flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>重新演示跳跃</span>
          </button>
        </div>

        <p className="text-xs text-white/60 leading-relaxed">
          切换不同歌词跳转与高亮时的动态效果，同步应用于播放器主页、歌词中心以及全屏三行歌词展示。
        </p>

        {/* Live Animated Preview Stage */}
        <div className="rounded-2xl bg-black/35 border border-white/10 px-5 py-6 flex flex-col items-start justify-center gap-2 overflow-hidden min-h-[112px]">
          <p className="text-xs text-white/38 transition-opacity">
            晚风轻拂过寂静的海面
          </p>
          <p
            key={`${personalization.lyricJumpStyle || 'silk'}-${lyricPreviewTick}`}
            className={`font-display text-lg sm:text-xl font-semibold text-white origin-left lumina-lyric-jump-${
              personalization.lyricJumpStyle || 'silk'
            }-forward`}
            style={{
              textShadow: `0 0 24px ${activePalette.primary}aa, 0 2px 10px rgba(0,0,0,0.6)`,
            }}
          >
            星光落入你眼底，化作流动的旋律
          </p>
          <p className="text-xs text-white/50">
            在每一句跃动间感受呼吸与韵律
          </p>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
          {LYRIC_JUMP_STYLE_OPTIONS.map((opt) => {
            const active = (personalization.lyricJumpStyle || 'silk') === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  updatePersonalization({ lyricJumpStyle: opt.id });
                  setLyricPreviewTick((n) => n + 1);
                  showToast(`已切换歌词跳跃风格：${opt.name}`);
                }}
                className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
                  active
                    ? 'bg-white/[0.13] border-white/35 shadow-lg'
                    : 'bg-white/[0.03] border-white/10 hover:bg-white/[0.07]'
                }`}
              >
                <div className="flex items-center justify-between gap-2 mb-1.5">
                  <span className="text-sm font-semibold text-white">{opt.name}</span>
                  <span
                    className={`px-2 py-0.5 rounded-md text-[10px] font-medium ${
                      active ? 'text-white' : 'bg-white/[0.08] text-white/60'
                    }`}
                    style={active ? { backgroundColor: `${activePalette.primary}55` } : undefined}
                  >
                    {opt.tag}
                  </span>
                </div>
                <p className="text-xs text-white/58 leading-relaxed">{opt.desc}</p>
              </button>
            );
          })}
        </div>
        </div>
        )}
      </section>

      {/* Main Player Right-Side Lyrics Toggle (moved from main player action bar) */}
      <section className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 p-4 sm:px-6 sm:py-5">
        <button
          type="button"
          role="switch"
          aria-checked={showLyricsInPlayer}
          onClick={() => {
            const next = !showLyricsInPlayer;
            setShowLyricsInPlayer(next);
            showToast(next ? '已开启主界面右侧歌词展示' : '已隐藏主界面右侧歌词');
          }}
          className="w-full flex items-center justify-between gap-4 text-left cursor-pointer"
        >
          <div className="space-y-1 min-w-0">
            <h2 className="text-sm sm:text-base font-semibold text-white">主界面右侧歌词展示</h2>
            <p className="text-xs text-white/55 leading-relaxed">
              开启后在播放器主界面右侧显示实时同步歌词面板；关闭后专辑封面居中展示。
            </p>
          </div>
          <span
            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
              showLyricsInPlayer ? 'bg-rose-500' : 'bg-white/20'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                showLyricsInPlayer ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </span>
        </button>
      </section>

      {/* Global MV Theater Skip Controls */}
      <section className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 p-5 sm:p-6 space-y-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-white">全局 MV 剧场跳过设置</h2>
          <p className="text-xs text-white/55">
            可分别独立开启或关闭；开启后将对所有歌曲生效，不再播放对应的 MV 剧场片段
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          {[
            {
              key: 'mvSkipIntro' as const,
              title: '跳过前瞻',
              desc: '播放歌曲时直接跳过前瞻 MV，立即开始播放歌曲音频。',
              enabled: Boolean(personalization.mvSkipIntro),
              onLabel: '已开启全局跳过前瞻',
              offLabel: '已恢复播放前瞻',
            },
            {
              key: 'mvSkipMidBreak' as const,
              title: '跳过中段',
              desc: '歌曲播放途中自动跳过中间剧场片段，保持音乐连续不中断。',
              enabled: Boolean(personalization.mvSkipMidBreak),
              onLabel: '已开启全局跳过中段',
              offLabel: '已恢复播放中段',
            },
            {
              key: 'mvSkipOutro' as const,
              title: '跳过后瞻',
              desc: '歌曲播放完毕后直接切到下一首，不再播放结尾后瞻 MV。',
              enabled: Boolean(personalization.mvSkipOutro),
              onLabel: '已开启全局跳过后瞻',
              offLabel: '已恢复播放后瞻',
            },
          ].map((item) => (
            <button
              key={item.key}
              type="button"
              role="switch"
              aria-checked={item.enabled}
              onClick={() => {
                const next = !item.enabled;
                updatePersonalization({ [item.key]: next });
                showToast(next ? item.onLabel : item.offLabel);
              }}
              className={`p-4 rounded-2xl border text-left transition-all cursor-pointer flex flex-col justify-between gap-3 ${
                item.enabled
                  ? 'bg-white/[0.12] border-rose-400/45 shadow-lg'
                  : 'bg-white/[0.03] border-white/10 hover:bg-white/[0.07]'
              }`}
            >
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-semibold text-white">{item.title}</span>
                <span
                  className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
                    item.enabled ? 'bg-rose-500' : 'bg-white/20'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                      item.enabled ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </span>
              </div>
              <p className="text-xs text-white/58 leading-relaxed">{item.desc}</p>
            </button>
          ))}
        </div>

        <button
          type="button"
          role="switch"
          aria-checked={Boolean(personalization.mvShowOnMainPage)}
          onClick={() => {
            const next = !personalization.mvShowOnMainPage;
            updatePersonalization({ mvShowOnMainPage: next });
            showToast(
              next
                ? '已开启：在所有界面背景直接展示 MV'
                : '已关闭全局 MV 画面展示（仅全屏时显示）'
            );
          }}
          className={`w-full p-4 rounded-2xl border text-left transition-all cursor-pointer flex items-center justify-between gap-4 ${
            personalization.mvShowOnMainPage
              ? 'bg-white/[0.12] border-sky-400/45 shadow-lg'
              : 'bg-white/[0.03] border-white/10 hover:bg-white/[0.07]'
          }`}
        >
          <div className="space-y-1 min-w-0">
            <p className="text-sm font-semibold text-white">在所有界面直接展示 MV 画面</p>
            <p className="text-xs text-white/58 leading-relaxed">
              开启后无需进入全屏，在播放器主页、歌单、搜歌、歌词、设置等任何界面都会播放 MV 背景；底层自动添加轻柔遮罩并完全穿透点击，不影响任何操作。
            </p>
          </div>
          <span
            className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ${
              personalization.mvShowOnMainPage ? 'bg-sky-500' : 'bg-white/20'
            }`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                personalization.mvShowOnMainPage ? 'translate-x-5' : 'translate-x-0'
              }`}
            />
          </span>
        </button>
      </section>

      {/* iOS 27 Liquid Glass Floating Button Customization & Live Preview (Collapsible) */}
      <section className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 overflow-hidden">
        <button
          type="button"
          onClick={() => toggleAccordion('liquidGlass')}
          aria-expanded={Boolean(openAccordions.liquidGlass)}
          className="w-full p-4 sm:px-6 sm:py-4 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Droplets className="w-5 h-5 shrink-0" style={{ color: activePalette.primary }} />
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-white">
                iOS 27 液态玻璃按钮外观
              </h2>
              <p className="text-xs text-white/50 truncate mt-0.5">
                {
                  { crystal: '晶透高折射', frosted: '磨砂柔光', prism: '极光棱镜' }[
                    personalization.liquidButtonTexture || 'crystal'
                  ]
                }{' '}
                ·{' '}
                {
                  { cover: '跟随封面色', clear: '纯净银白', rose: '柔和玫瑰粉' }[
                    personalization.liquidButtonTint || 'cover'
                  ]
                }{' '}
                ·{' '}
                {
                  { jelly: '弹性果冻', subtle: '轻柔微光', static: '静态通透' }[
                    personalization.liquidButtonMotion || 'jelly'
                  ]
                }
              </p>
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-white/60 shrink-0 transition-transform duration-200 ${
              openAccordions.liquidGlass ? 'rotate-180' : ''
            }`}
          />
        </button>

        {openAccordions.liquidGlass && (
        <div className="px-5 pb-5 sm:px-6 sm:pb-6 pt-3 space-y-5 border-t border-white/8">
        <p className="text-xs text-white/55">
          应用于播放前瞻/中段/后段时的左上角跳过按钮，以及左下角的「全屏展示」与「浏览器全屏」按钮
        </p>

        {/* Interactive Luminous Live Preview Stage */}
        <div
          className="relative rounded-2xl border border-white/12 p-6 sm:p-8 flex flex-wrap items-center justify-center gap-4 overflow-hidden"
          style={{
            background: `radial-gradient(circle at 20% 25%, ${activePalette.primary}55 0%, transparent 52%), radial-gradient(circle at 80% 70%, ${activePalette.secondary}55 0%, transparent 55%), linear-gradient(135deg, #160918 0%, #0b1024 55%, #1d0c1c 100%)`,
          }}
        >
          <LiquidGlassButton
            size="lg"
            texture={personalization.liquidButtonTexture || 'crystal'}
            tint={personalization.liquidButtonTint || 'cover'}
            motion={personalization.liquidButtonMotion || 'jelly'}
          >
            <SkipForward className="w-4 h-4 shrink-0" />
            <span>跳过前瞻</span>
          </LiquidGlassButton>

          <LiquidGlassButton
            size="md"
            texture={personalization.liquidButtonTexture || 'crystal'}
            tint={personalization.liquidButtonTint || 'cover'}
            motion={personalization.liquidButtonMotion || 'jelly'}
          >
            <Maximize2 className="w-3.5 h-3.5 shrink-0" />
            <span>全屏展示</span>
          </LiquidGlassButton>

          <LiquidGlassButton
            size="md"
            texture={personalization.liquidButtonTexture || 'crystal'}
            tint={personalization.liquidButtonTint || 'cover'}
            motion={personalization.liquidButtonMotion || 'jelly'}
            active
          >
            <Monitor className="w-3.5 h-3.5 shrink-0" />
            <span>浏览器全屏</span>
          </LiquidGlassButton>
        </div>

        {/* 1. Texture Selector */}
        <div className="space-y-2.5">
          <h3 className="text-xs font-medium text-white/70">质感方向</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {[
              {
                id: 'crystal' as const,
                title: '晶透高折射玻璃',
                desc: '高通透光学镜片感，锐利高光边缘与细腻色散。',
              },
              {
                id: 'frosted' as const,
                title: '磨砂柔光玻璃',
                desc: '柔和细腻雾面折射，明亮视频背景下文字更清晰。',
              },
              {
                id: 'prism' as const,
                title: '极光棱镜玻璃',
                desc: '环绕虹膜色散光边与棱镜折射光泽，极具辨识度。',
              },
            ].map((opt) => {
              const active = (personalization.liquidButtonTexture || 'crystal') === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    updatePersonalization({ liquidButtonTexture: opt.id });
                    showToast(`已切换液态玻璃质感：${opt.title}`);
                  }}
                  className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                    active
                      ? 'bg-white/[0.13] border-white/35 shadow-lg'
                      : 'bg-white/[0.03] border-white/10 hover:bg-white/[0.07]'
                  }`}
                >
                  <div className="text-sm font-semibold text-white">{opt.title}</div>
                  <p className="text-xs text-white/55 mt-1 leading-relaxed">{opt.desc}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. Tint Selector */}
        <div className="space-y-2.5">
          <h3 className="text-xs font-medium text-white/70">底色与折射光晕</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {[
              {
                id: 'cover' as const,
                title: '跟随封面主色调',
                desc: '自动汲取当前播放歌曲的专辑封面色进行动态染色。',
              },
              {
                id: 'clear' as const,
                title: '纯净无色透明玻璃',
                desc: '接近原生 iOS 的银白透明玻璃，百搭耐看。',
              },
              {
                id: 'rose' as const,
                title: '柔和玫瑰粉玻璃光晕',
                desc: '温润浪漫的浅玫瑰折射底色与微光边缘。',
              },
            ].map((opt) => {
              const active = (personalization.liquidButtonTint || 'cover') === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    updatePersonalization({ liquidButtonTint: opt.id });
                    showToast(`已切换液态玻璃配色：${opt.title}`);
                  }}
                  className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                    active
                      ? 'bg-white/[0.13] border-white/35 shadow-lg'
                      : 'bg-white/[0.03] border-white/10 hover:bg-white/[0.07]'
                  }`}
                >
                  <div className="text-sm font-semibold text-white">{opt.title}</div>
                  <p className="text-xs text-white/55 mt-1 leading-relaxed">{opt.desc}</p>
                </button>
              );
            })}
          </div>
        </div>

        {/* 3. Motion Selector */}
        <div className="space-y-2.5">
          <h3 className="text-xs font-medium text-white/70">动态交互质感</h3>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {[
              {
                id: 'jelly' as const,
                title: '流体高光 + 弹性果冻',
                desc: '悬停斜向扫光、光标跟随折射与灵动弹簧按压回弹。',
              },
              {
                id: 'subtle' as const,
                title: '轻柔微光 + 平滑按压',
                desc: '克制的内部柔光流动与细腻平滑的轻触反馈。',
              },
              {
                id: 'static' as const,
                title: '静态通透玻璃',
                desc: '零额外动态效果，更加冷静克制且省电。',
              },
            ].map((opt) => {
              const active = (personalization.liquidButtonMotion || 'jelly') === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    updatePersonalization({ liquidButtonMotion: opt.id });
                    showToast(`已切换液态玻璃动效：${opt.title}`);
                  }}
                  className={`p-3.5 rounded-2xl border text-left transition-all cursor-pointer ${
                    active
                      ? 'bg-white/[0.13] border-white/35 shadow-lg'
                      : 'bg-white/[0.03] border-white/10 hover:bg-white/[0.07]'
                  }`}
                >
                  <div className="text-sm font-semibold text-white">{opt.title}</div>
                  <p className="text-xs text-white/55 mt-1 leading-relaxed">{opt.desc}</p>
                </button>
              );
            })}
          </div>
        </div>
        </div>
        )}
      </section>

      {/* Theme & Color Sync (Collapsible) */}
      <section className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 overflow-hidden">
        <button
          type="button"
          onClick={() => toggleAccordion('theme')}
          aria-expanded={Boolean(openAccordions.theme)}
          className="w-full p-4 sm:px-6 sm:py-4 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Palette className="w-5 h-5 shrink-0" style={{ color: activePalette.primary }} />
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-white">主题与配色方案</h2>
              <p className="text-xs text-white/50 truncate mt-0.5">
                {THEME_OPTIONS.find((t) => t.id === personalization.themePreset)?.name ||
                  '智能封面流彩'}
              </p>
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-white/60 shrink-0 transition-transform duration-200 ${
              openAccordions.theme ? 'rotate-180' : ''
            }`}
          />
        </button>

        {openAccordions.theme && (
        <div className="px-5 pb-5 sm:px-6 sm:pb-6 pt-3 space-y-5 border-t border-white/8">

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {THEME_OPTIONS.map((t) => {
            const active = personalization.themePreset === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() =>
                  updatePersonalization({
                    themePreset: t.id,
                    followCoverColor: t.id === 'adaptive',
                  })
                }
                className={`p-4 rounded-2xl border text-left transition-all cursor-pointer ${
                  active
                    ? 'bg-white/[0.12] border-white/30'
                    : 'bg-white/[0.03] border-white/10 hover:bg-white/[0.06]'
                }`}
              >
                <div
                  className="w-full h-10 rounded-xl mb-3 shadow-inner"
                  style={{ background: t.swatch }}
                />
                <p className="text-sm font-medium text-white">{t.name}</p>
                <p className="text-xs text-white/55 mt-1 leading-relaxed">{t.desc}</p>
              </button>
            );
          })}
        </div>

        <label className="flex items-center justify-between p-4 rounded-2xl bg-white/[0.04] border border-white/10 cursor-pointer">
          <div>
            <span className="text-sm font-medium text-white block">
              液态波浪与光效自动跟随专辑封面主色
            </span>
            <span className="text-xs text-white/55 block mt-0.5">
              切换不同歌曲时，播放器将读取封面色彩并平滑过渡视觉色调
            </span>
          </div>
          <input
            type="checkbox"
            checked={personalization.followCoverColor}
            onChange={(e) =>
              updatePersonalization({
                followCoverColor: e.target.checked,
                ...(e.target.checked ? { themePreset: 'adaptive' } : {}),
              })
            }
            className="accent-rose-500 w-4 h-4 shrink-0"
          />
        </label>
        </div>
        )}
      </section>

      {/* Visualizers & Animation Intensity (Collapsible) */}
      <section className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 overflow-hidden">
        <button
          type="button"
          onClick={() => toggleAccordion('visualizer')}
          aria-expanded={Boolean(openAccordions.visualizer)}
          className="w-full p-4 sm:px-6 sm:py-4 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Waves className="w-5 h-5 shrink-0" style={{ color: activePalette.secondary }} />
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-white">性能开关与可视化</h2>
              <p className="text-xs text-white/50 truncate mt-0.5">
                {(() => {
                  const disabledCount = [
                    personalization.enableGlassBlur !== false,
                    personalization.showBackgroundBlobs !== false,
                    personalization.showBackgroundRipples !== false,
                    personalization.showLiquidWave,
                    personalization.mvBackgroundEnabled !== false,
                    audioSettings.masterEnabled,
                  ].filter((enabled) => !enabled).length;
                  const modeLabel = { low: '低功耗', balanced: '均衡流畅', high: '高帧绚丽' }[
                    personalization.animationIntensity || 'balanced'
                  ];
                  return disabledCount > 0
                    ? `${modeLabel} · 已关闭 ${disabledCount} 项高耗能效果`
                    : `${modeLabel} · 全部效果已开启 · 光晕 ${personalization.glowIntensity ?? 65}%`;
                })()}
              </p>
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-white/60 shrink-0 transition-transform duration-200 ${
              openAccordions.visualizer ? 'rotate-180' : ''
            }`}
          />
        </button>

        {openAccordions.visualizer && (
        <div className="px-5 pb-5 sm:px-6 sm:pb-6 pt-3 space-y-5 border-t border-white/8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-white/55">
              可按需单独关闭最耗性能的渲染与解码模块，修改后立即生效
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  updatePersonalization({
                    enableGlassBlur: false,
                    showBackgroundBlobs: false,
                    showBackgroundRipples: false,
                    showLiquidWave: false,
                    dynamicBackgroundGlow: false,
                    reducedMotion: true,
                    animationIntensity: 'low',
                  });
                  showToast('已开启流畅省电模式（已关闭毛玻璃、动态背景与波浪画布）');
                }}
                className="min-h-[34px] px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/30 text-xs font-medium text-emerald-200 transition-colors cursor-pointer"
              >
                一键流畅省电
              </button>
              <button
                type="button"
                onClick={() => {
                  updatePersonalization({
                    enableGlassBlur: true,
                    showBackgroundBlobs: true,
                    showBackgroundRipples: true,
                    showLiquidWave: true,
                    dynamicBackgroundGlow: true,
                    reducedMotion: false,
                    mvBackgroundEnabled: true,
                    animationIntensity: 'balanced',
                  });
                  updateAudioSettings({ masterEnabled: true });
                  showToast('已恢复默认视觉与音效开关');
                }}
                className="min-h-[34px] px-3 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-xs text-white/80 hover:text-white transition-colors cursor-pointer"
              >
                全部恢复开启
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
            {(
              [
                {
                  key: 'enableGlassBlur',
                  title: '全局毛玻璃模糊效果',
                  desc: '关闭后移除全站高强度模糊与液态玻璃滤镜，改用半透明纯色层（对显卡提速最明显）',
                  checked: personalization.enableGlassBlur !== false,
                  onToggle: (next: boolean) => {
                    updatePersonalization({ enableGlassBlur: next });
                    showToast(next ? '已开启全局毛玻璃模糊' : '已关闭全局毛玻璃模糊');
                  },
                },
                {
                  key: 'showBackgroundBlobs',
                  title: '动态背景流体光斑',
                  desc: '关闭后隐藏 4 层超大渐变流动光斑，保留轻量静态深色渐变背景',
                  checked: personalization.showBackgroundBlobs !== false,
                  onToggle: (next: boolean) => {
                    updatePersonalization({ showBackgroundBlobs: next });
                    showToast(next ? '已开启背景流体光斑' : '已关闭背景流体光斑');
                  },
                },
                {
                  key: 'showBackgroundRipples',
                  title: '动态背景水波纹画布',
                  desc: '关闭后停止全屏实时水波纹 Canvas 重绘，减少每帧 GPU 绘制开销',
                  checked: personalization.showBackgroundRipples !== false,
                  onToggle: (next: boolean) => {
                    updatePersonalization({ showBackgroundRipples: next });
                    showToast(next ? '已开启背景水波纹' : '已关闭背景水波纹');
                  },
                },
                {
                  key: 'showLiquidWave',
                  title: '底部多层液态音频波浪',
                  desc: '关闭后停止底部随音频频谱起伏的实时波浪 Canvas 动画',
                  checked: Boolean(personalization.showLiquidWave),
                  onToggle: (next: boolean) => {
                    updatePersonalization({ showLiquidWave: next });
                    showToast(next ? '已开启底部液态波浪' : '已关闭底部液态波浪');
                  },
                },
                {
                  key: 'mvBackgroundEnabled',
                  title: 'MV 视频背景渲染与解码',
                  desc: '关闭后不再加载和解码高清 MV 视频，大幅降低显卡与内存占用',
                  checked: personalization.mvBackgroundEnabled !== false,
                  onToggle: (next: boolean) => {
                    updatePersonalization({ mvBackgroundEnabled: next });
                    showToast(next ? '已开启 MV 视频背景渲染' : '已关闭 MV 视频背景渲染');
                  },
                },
                {
                  key: 'dspMasterEnabled',
                  title: '实时音效处理 (DSP)',
                  desc: '关闭后旁路 7 段均衡器、环绕声、混响与压缩器，直通原始音频',
                  checked: Boolean(audioSettings.masterEnabled),
                  onToggle: (next: boolean) => {
                    updateAudioSettings({ masterEnabled: next });
                    showToast(next ? '已开启实时音效处理' : '已关闭实时音效处理（直通原声）');
                  },
                },
                {
                  key: 'dynamicBackgroundGlow',
                  title: '背景流体随音乐响应',
                  desc: '保持缓慢水流节奏，随低频与音量轻微呼吸起伏（关闭可省音频采样）',
                  checked: Boolean(personalization.dynamicBackgroundGlow),
                  onToggle: (next: boolean) => {
                    updatePersonalization({ dynamicBackgroundGlow: next });
                  },
                },
                {
                  key: 'reducedMotion',
                  title: '减少动态效果',
                  desc: '开启后暂停连续背景流动，并自动兼容系统减弱动态效果选项',
                  checked: Boolean(personalization.reducedMotion),
                  onToggle: (next: boolean) => {
                    updatePersonalization({ reducedMotion: next });
                  },
                },
              ] as const
            ).map((item) => (
              <button
                key={item.key}
                type="button"
                role="switch"
                aria-checked={item.checked}
                onClick={() => item.onToggle(!item.checked)}
                className={`p-4 rounded-2xl border text-left transition-all cursor-pointer flex items-start justify-between gap-4 ${
                  item.checked
                    ? 'bg-white/[0.08] border-white/20'
                    : 'bg-white/[0.025] border-white/10 hover:bg-white/[0.05]'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <span className="text-sm font-medium text-white block">{item.title}</span>
                  <span className="text-xs text-white/55 block leading-relaxed">{item.desc}</span>
                </div>
                <span
                  className={`relative w-11 h-6 rounded-full transition-colors shrink-0 mt-0.5 ${
                    item.checked ? 'bg-rose-500' : 'bg-white/20'
                  }`}
                >
                  <span
                    className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                      item.checked ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </span>
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
            <div className="p-4 rounded-2xl bg-white/[0.04] border border-white/10">
              <span className="text-xs text-white/70 block mb-2.5">
                渲染帧率与强度（低配设备推荐「低功耗」）
              </span>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'low', label: '低功耗' },
                    { id: 'balanced', label: '均衡流畅' },
                    { id: 'high', label: '高帧绚丽' },
                  ] as { id: AnimationIntensity; label: string }[]
                ).map((opt) => {
                  const active = personalization.animationIntensity === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() =>
                        updatePersonalization({ animationIntensity: opt.id })
                      }
                      className={`py-2 px-2.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                        active
                          ? 'bg-white/15 border-white/30 text-white'
                          : 'bg-white/[0.03] border-white/10 text-white/65 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="p-4 rounded-2xl bg-white/[0.04] border border-white/10 flex flex-col justify-center">
              <div className="flex justify-between text-xs mb-2">
                <span className="text-white/85">液态光影明度</span>
                <span className="font-mono-tabular text-white/75">
                  {personalization.glowIntensity}%
                </span>
              </div>
              <input
                type="range"
                min={10}
                max={100}
                value={personalization.glowIntensity}
                disabled={
                  !personalization.dynamicBackgroundGlow &&
                  personalization.showBackgroundBlobs === false &&
                  personalization.showBackgroundRipples === false
                }
                onChange={(e) =>
                  updatePersonalization({ glowIntensity: Number(e.target.value) })
                }
                className="lumina-range w-full"
              />
            </div>
          </div>
        </div>
        )}
      </section>

      {/* IndexedDB Storage Diagnostics & Management (Collapsible) */}
      <section className="rounded-3xl bg-white/[0.045] backdrop-blur-xl border border-white/10 overflow-hidden">
        <button
          type="button"
          onClick={() => toggleAccordion('storage')}
          aria-expanded={Boolean(openAccordions.storage)}
          className="w-full p-4 sm:px-6 sm:py-4 flex items-center justify-between gap-3 text-left hover:bg-white/[0.03] transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            <Database className="w-5 h-5 shrink-0" style={{ color: activePalette.primary }} />
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-semibold text-white">
                本地存储管理 (IndexedDB)
              </h2>
              <p className="text-xs text-white/50 truncate mt-0.5 font-mono-tabular">
                {tracks.length} 首曲目 · 已用 {formatFileSize(storageInfo.usageBytes)} /{' '}
                {(effectiveQuotaBytes / (1024 * 1024 * 1024)).toFixed(1)} GB
              </p>
            </div>
          </div>
          <ChevronDown
            className={`w-4 h-4 text-white/60 shrink-0 transition-transform duration-200 ${
              openAccordions.storage ? 'rotate-180' : ''
            }`}
          />
        </button>

        {openAccordions.storage && (
        <div className="px-5 pb-5 sm:px-6 sm:pb-6 pt-3 space-y-4 border-t border-white/8">
        <div className="flex items-center justify-end gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleRequestPersistentQuota}
            className="px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/16 border border-white/14 text-xs font-medium text-white/90 transition-colors cursor-pointer"
          >
            {storageInfo.persisted ? '持久化保护已开启 (100 GB)' : '申请 100 GB 持久化存储'}
          </button>
          <button
            type="button"
            onClick={refreshStorage}
            className="p-2 rounded-xl bg-white/8 hover:bg-white/14 text-white/70 hover:text-white transition-colors cursor-pointer"
            title="刷新存储空间统计"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-2">
          <div className="flex flex-wrap justify-between gap-2 text-xs text-white/75 font-mono-tabular">
            <span>
              已保存 {tracks.length} 首曲目 · {savedAudioPresets.length} 套音效预设
              {inventory && inventory.mvExportResultsCount > 0
                ? ` · ${inventory.mvExportResultsCount} 个已导出 MV 缓存 (${formatFileSize(
                    inventory.mvExportResultsBytes
                  )})`
                : ''}{' '}
              · 已用 {formatFileSize(storageInfo.usageBytes)}
            </span>
            <span>
              可用配额 {(effectiveQuotaBytes / (1024 * 1024 * 1024)).toFixed(1)} GB
            </span>
          </div>

          <div className="w-full h-2 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full rounded-full transition-all duration-500"
              style={{
                width: `${usagePct}%`,
                background: `linear-gradient(90deg, ${activePalette.primary}, ${activePalette.secondary})`,
              }}
            />
          </div>

          {storageInfo.browserQuotaBytes > 0 &&
            storageInfo.browserQuotaBytes < effectiveQuotaBytes && (
              <p className="text-[11px] text-white/50 leading-relaxed">
                应用已扩展至 100.0 GB 配额管理；注：当前浏览器内核报告设备可用沙盒上限约为{' '}
                {(storageInfo.browserQuotaBytes / (1024 * 1024 * 1024)).toFixed(1)} GB
                （实际可写入容量仍取决于设备剩余存储与浏览器磁盘策略，大曲库建议配合下方分卷导出备份）。
              </p>
            )}
        </div>

        <StorageManagerPanel
          accentColor={activePalette.primary}
          secondaryColor={activePalette.secondary}
          onDataChanged={async () => {
            await reloadAllLibraryData();
            await reloadTasksFromStorage();
            await refreshStorage();
          }}
          showToast={showToast}
        />

        {backupProgress && (
          <div className="p-3 rounded-xl bg-white/[0.08] border border-white/20 text-xs text-white flex items-center gap-2.5">
            <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
            <span>{backupProgress}</span>
          </div>
        )}

        {backupNotice && (
          <div className="p-3.5 rounded-xl bg-white/[0.06] border border-white/15 text-xs text-white/90 leading-relaxed flex items-start gap-2">
            <CheckCircle2
              className="w-4 h-4 shrink-0 mt-0.5"
              style={{ color: activePalette.primary }}
            />
            <span>{backupNotice}</span>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-3 pt-1">
          <input
            ref={importInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={handleSelectImportFiles}
          />
          <button
            type="button"
            disabled={backupBusy}
            onClick={() => importInputRef.current?.click()}
            className={`px-4 py-2.5 rounded-xl border text-xs font-medium text-white flex items-center gap-2 cursor-pointer disabled:opacity-50 transition-colors ${
              activeBackupPanel === 'import'
                ? 'bg-white/20 border-white/35'
                : 'bg-white/10 hover:bg-white/16 border-white/15'
            }`}
          >
            <Upload className="w-4 h-4" />
            <span>导入数据 (支持 .lumina 分卷 / .json)</span>
          </button>

          <button
            type="button"
            disabled={backupBusy}
            onClick={() =>
              setActiveBackupPanel((prev) => (prev === 'export' ? 'none' : 'export'))
            }
            className={`px-4 py-2.5 rounded-xl border text-xs font-medium text-white flex items-center gap-2 cursor-pointer disabled:opacity-50 transition-colors ${
              activeBackupPanel === 'export'
                ? 'bg-white/20 border-white/35'
                : 'bg-white/10 hover:bg-white/16 border-white/15'
            }`}
          >
            <Download className="w-4 h-4" />
            <span>选择数据导出 (.lumina / JSON)</span>
            {activeBackupPanel === 'export' ? (
              <ChevronUp className="w-3.5 h-3.5 opacity-80" />
            ) : (
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
            )}
          </button>

          <div className="ml-auto flex items-center gap-2">
            <button
              type="button"
              onClick={async () => {
                const ok = await confirmDanger({
                  title: '清空或重置本地曲库',
                  message:
                    '确定要清空当前浏览器中的所有本地曲目、专辑封面、歌单、MV 视频与分离音轨吗？此操作无法撤销。',
                  detail: '建议清空前先导出数据包备份；服务端已加密保存的 AI API 密钥不会被删除。',
                  confirmLabel: '确认清空所有数据',
                  tone: 'danger',
                });
                if (!ok) return;
                await resetLibrary();
                await refreshStorage();
                showToast('已清空本地曲库');
              }}
              className="px-4 py-2.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 text-xs font-medium text-rose-200 flex items-center gap-2 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              <span>清空或重置曲库</span>
            </button>
          </div>
        </div>

        {/* Selectable Export Options Drawer */}
        {activeBackupPanel === 'export' && (
          <div className="rounded-2xl bg-black/30 border border-white/15 p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  选择要导出的数据与调整项
                </h3>
                <p className="text-xs text-white/55 mt-0.5">
                  支持分块流式打包大体积音视频；若需快速同步设置、歌词与 MV 前瞻/后端时间，可选用「轻量同步」
                </p>
              </div>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setExportOptions({ ...DEFAULT_BACKUP_EXPORT_OPTIONS })}
                  className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/18 text-[11px] text-white cursor-pointer"
                >
                  全选完整数据
                </button>
                <button
                  type="button"
                  onClick={() => setExportOptions({ ...LIGHTWEIGHT_BACKUP_OPTIONS })}
                  className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/18 text-[11px] text-white cursor-pointer"
                >
                  轻量同步 (不含音视频大文件)
                </button>
                <button
                  type="button"
                  onClick={() => setExportOptions({ ...MV_TIMELINE_ONLY_BACKUP_OPTIONS })}
                  className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/18 text-[11px] text-white cursor-pointer"
                >
                  仅 MV 前瞻/后端时间
                </button>
                <button
                  type="button"
                  onClick={() => setExportOptions({ ...AUDIO_ONLY_BACKUP_OPTIONS })}
                  className="px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/18 text-[11px] text-white cursor-pointer"
                >
                  仅音效与预设方案
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {(
                [
                  {
                    key: 'includeTracksMeta',
                    title: '新增曲目信息与歌词微调',
                    desc: `${inventory?.tracksMetaCount ?? tracks.length} 首（曲目信息、封面、收藏、编辑/翻译歌词、歌词时间偏移）`,
                  },
                  {
                    key: 'includeTrackAudio',
                    title: '歌曲音频文件本体',
                    desc: `${inventory?.tracksAudioCount ?? 0} 份 · ${formatFileSize(
                      inventory?.tracksAudioBytes ?? 0
                    )}（MP3 / FLAC / WAV 等原始音频）`,
                  },
                  {
                    key: 'includePlaylists',
                    title: '自建播放列表与歌单排序',
                    desc: `${inventory?.playlistsCount ?? 0} 个歌单`,
                  },
                  {
                    key: 'includeMvTimelines',
                    title: 'MV 前瞻时间、后段时间与剧场调整',
                    desc: `${inventory?.mvTimelinesCount ?? 0} 项（前瞻起点、后段尾声、中段断点、模糊/透明度、外链与待匹配预设）`,
                  },
                  {
                    key: 'includeMvVideos',
                    title: 'MV 本地视频文件本体',
                    desc: `${inventory?.mvVideosCount ?? 0} 个视频 · ${formatFileSize(
                      inventory?.mvVideosBytes ?? 0
                    )}`,
                  },
                  {
                    key: 'includeStems',
                    title: 'AI 分离人声/伴奏缓存音轨',
                    desc: `${inventory?.stemsCount ?? 0} 组 · ${formatFileSize(
                      inventory?.stemsBytes ?? 0
                    )}`,
                  },
                  {
                    key: 'includeAudioSettings',
                    title: '音质、DSP 音效与已保存音效方案',
                    desc: `含 ${
                      inventory?.savedAudioPresetsCount ?? savedAudioPresets.length
                    } 套已保存音效方案、7 段均衡器 EQ、3D 环绕、混响与人声平衡比例`,
                  },
                  {
                    key: 'includePersonalization',
                    title: '界面个性化与播放偏好',
                    desc: '主题色彩、界面字体、动态光效、液态波浪、MV UI 淡入淡出与循环模式',
                  },
                  {
                    key: 'includeAiData',
                    title: 'AI 智能管理中心数据与任务记录',
                    desc: `${inventory?.aiProvidersCount ?? 0} 个 AI 服务、${
                      inventory?.stemServicesCount ?? 0
                    } 个分离引擎、${inventory?.aiTasksCount ?? 0} 条任务记录${
                      (inventory?.aiSavedKeysCount ?? 0) > 0
                        ? `（含 ${inventory?.aiSavedKeysCount} 把已保存密钥，下方可设密码加密打包）`
                        : '（含默认引擎与内置模型偏好）'
                    }`,
                  },
                ] as {
                  key: keyof BackupSelectionOptions;
                  title: string;
                  desc: string;
                }[]
              ).map((item) => (
                <label
                  key={item.key}
                  className="flex items-start justify-between gap-3 p-3 rounded-xl bg-white/[0.04] border border-white/10 hover:bg-white/[0.07] cursor-pointer"
                >
                  <div>
                    <span className="text-xs font-medium text-white block">
                      {item.title}
                    </span>
                    <span className="text-[11px] text-white/55 block mt-0.5 leading-relaxed">
                      {item.desc}
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={exportOptions[item.key]}
                    onChange={(e) =>
                      setExportOptions((prev) => ({
                        ...prev,
                        [item.key]: e.target.checked,
                      }))
                    }
                    className="accent-rose-500 w-4 h-4 mt-0.5 shrink-0"
                  />
                </label>
              ))}
            </div>

            {exportOptions.includeAiData && (
              <div className="rounded-xl bg-white/[0.04] border border-white/12 p-3.5 space-y-2">
                <div className="flex items-center gap-2 text-xs font-medium text-white">
                  <Lock className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                  <span>AI 智能管理中心密钥加密打包密码（可选）</span>
                </div>
                <p className="text-[11px] text-white/55 leading-relaxed">
                  {(inventory?.aiSavedKeysCount ?? 0) > 0
                    ? `检测到服务端保险库已保存 ${inventory?.aiSavedKeysCount} 把第三方 API 密钥。输入 ≥4 位密码将通过 AES-256-GCM 加密后随数据包一起下载；留空则仅导出服务地址、模型与偏好配置（绝不明文导出密钥，也不含内置通道系统密钥）。`
                    : '当前暂无第三方 API 密钥；导出数据包将自动包含默认服务、内置模型偏好、服务配置与任务记录。'}
                </p>
                {(inventory?.aiSavedKeysCount ?? 0) > 0 && (
                  <input
                    type="password"
                    value={aiExportPassphrase}
                    onChange={(e) => setAiExportPassphrase(e.target.value)}
                    autoComplete="new-password"
                    placeholder="输入 ≥4 位密码以加密打包已保存的 API 密钥（留空则不打包密钥）"
                    className="w-full sm:max-w-md px-3 py-2 rounded-xl bg-black/35 border border-white/15 text-xs text-white font-mono-tabular outline-none focus:border-white/40"
                  />
                )}
              </div>
            )}

            {/* Multi-volume Download List when backup was safely sharded */}
            {readyVolumes.length > 1 && (
              <div className="rounded-xl bg-white/[0.05] border border-white/15 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-white">
                    安全分卷导出列表（共 {readyVolumes.length} 个分卷 · 零拷贝防崩溃）
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      revokeActiveExportUrls();
                      setReadyVolumes([]);
                    }}
                    className="text-[11px] text-white/60 hover:text-white cursor-pointer"
                  >
                    清除列表
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {readyVolumes.map((vol) => (
                    <div
                      key={vol.index}
                      className="flex items-center justify-between gap-2.5 p-2.5 rounded-lg bg-black/30 border border-white/10"
                    >
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-white truncate">
                          分卷 {vol.index}/{vol.total} · {formatFileSize(vol.sizeBytes)}
                        </p>
                        <p className="text-[11px] text-white/55 truncate">
                          {vol.summary}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => triggerDownloadVolume(vol)}
                        className={`px-3 py-1.5 rounded-lg text-[11px] font-medium shrink-0 cursor-pointer ${
                          vol.downloaded
                            ? 'bg-emerald-500/20 border border-emerald-400/35 text-emerald-100'
                            : 'bg-white/15 hover:bg-white/25 text-white'
                        }`}
                      >
                        {vol.downloaded ? '再次下载' : '点击下载'}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Large-data export transport mode */}
            {estimatedExportBytes >= 20 * 1024 * 1024 && (
              <div className="rounded-xl bg-white/[0.04] border border-white/10 p-3 space-y-2">
                <span className="text-[11px] font-medium text-white/80 block">
                  大体积导出模式（≥20 MB 自动采用 .lumina 零拷贝容器，不经过 Base64 膨胀与 JS 堆复制）
                </span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setExportVolumeMode('auto')}
                    className={`px-3 py-1.5 rounded-lg text-[11px] border cursor-pointer ${
                      exportVolumeMode === 'auto' || exportVolumeMode === 'sharded'
                        ? 'bg-white/20 border-white/35 text-white'
                        : 'bg-white/5 border-white/10 text-white/65 hover:text-white'
                    }`}
                  >
                    自动安全分卷 (每卷 ≤350 MB · 手机/平板 2GB+ 推荐)
                  </button>
                  {supportsFileSystemPicker && (
                    <button
                      type="button"
                      onClick={() => setExportVolumeMode('single-stream')}
                      className={`px-3 py-1.5 rounded-lg text-[11px] border cursor-pointer ${
                        exportVolumeMode === 'single-stream'
                          ? 'bg-white/20 border-white/35 text-white'
                          : 'bg-white/5 border-white/10 text-white/65 hover:text-white'
                      }`}
                    >
                      桌面单文件直写磁盘 (8MB 流式直写)
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setExportVolumeMode('single-blob')}
                    className={`px-3 py-1.5 rounded-lg text-[11px] border cursor-pointer ${
                      exportVolumeMode === 'single-blob'
                        ? 'bg-white/20 border-white/35 text-white'
                        : 'bg-white/5 border-white/10 text-white/65 hover:text-white'
                    }`}
                  >
                    合并单文件下载
                  </button>
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/10">
              <span className="text-xs text-white/65 font-mono-tabular">
                预计导出体积：约 {formatFileSize(estimatedExportBytes)}
                {estimatedExportBytes > SAFE_BROWSER_VOLUME_BYTES
                  ? '（2GB 级媒体将自动零拷贝分卷打包，绝不内存崩溃）'
                  : estimatedExportBytes >= 20 * 1024 * 1024
                  ? '（.lumina 零拷贝无损打包）'
                  : '（轻量 .json 文件）'}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={backupBusy}
                  onClick={() => setActiveBackupPanel('none')}
                  className="px-3.5 py-2 rounded-xl bg-white/8 hover:bg-white/14 text-xs text-white/80 cursor-pointer"
                >
                  收起
                </button>
                <button
                  type="button"
                  disabled={backupBusy || !hasAnyExportSelected}
                  onClick={handleConfirmExportBackup}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  style={{
                    background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                  }}
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>确认导出数据包</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Sharded volumes download panel even after closing export drawer */}
        {activeBackupPanel !== 'export' && readyVolumes.length > 1 && (
          <div className="rounded-2xl bg-black/30 border border-white/15 p-4 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-white">
                待下载导出分卷（共 {readyVolumes.length} 卷）
              </span>
              <button
                type="button"
                onClick={() => {
                  revokeActiveExportUrls();
                  setReadyVolumes([]);
                }}
                className="text-[11px] text-white/60 hover:text-white cursor-pointer"
              >
                完成并关闭
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {readyVolumes.map((vol) => (
                <div
                  key={vol.index}
                  className="flex items-center justify-between gap-2.5 p-2.5 rounded-lg bg-white/[0.04] border border-white/10"
                >
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-white truncate">
                      分卷 {vol.index}/{vol.total} · {formatFileSize(vol.sizeBytes)}
                    </p>
                    <p className="text-[11px] text-white/55 truncate">{vol.summary}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => triggerDownloadVolume(vol)}
                    className={`px-3 py-1.5 rounded-lg text-[11px] font-medium shrink-0 cursor-pointer ${
                      vol.downloaded
                        ? 'bg-emerald-500/20 border border-emerald-400/35 text-emerald-100'
                        : 'bg-white/15 hover:bg-white/25 text-white'
                    }`}
                  >
                    {vol.downloaded ? '再次下载' : '点击下载'}
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Selectable Import Options & Auto-Save Confirmation Drawer */}
        {activeBackupPanel === 'import' && inspectedBatch && (
          <div className="rounded-2xl bg-black/30 border border-white/15 p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  选择要导入并自动保存的数据项
                </h3>
                <p className="text-xs text-white/60 mt-0.5">
                  {inspectedBatch.items.length === 1
                    ? `文件：${inspectedBatch.items[0].fileName}`
                    : `已批量选中 ${inspectedBatch.items.length} 个分卷文件`}
                  （共 {formatFileSize(inspectedBatch.totalSizeBytes)}）
                  {inspectedBatch.exportedAt
                    ? ` · 导出时间：${new Date(inspectedBatch.exportedAt).toLocaleString()}`
                    : ''}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setImportMode('merge')}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-medium border cursor-pointer ${
                    importMode === 'merge'
                      ? 'bg-white/20 border-white/35 text-white'
                      : 'bg-white/5 border-white/10 text-white/65 hover:text-white'
                  }`}
                >
                  智能合并与覆盖同项 (推荐)
                </button>
                <button
                  type="button"
                  onClick={() => setImportMode('replace')}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-medium border cursor-pointer ${
                    importMode === 'replace'
                      ? 'bg-rose-500/25 border-rose-400/50 text-rose-100'
                      : 'bg-white/5 border-white/10 text-white/65 hover:text-white'
                  }`}
                >
                  清空所选类别后写入
                </button>
              </div>
            </div>

            {inspectedBatch.missingSplitChunksWarning && (
              <div className="rounded-xl bg-amber-500/15 border border-amber-400/35 px-3.5 py-2.5 text-xs text-amber-100 leading-relaxed">
                {inspectedBatch.missingSplitChunksWarning}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
              {(
                [
                  {
                    key: 'includeTracksMeta',
                    available: inspectedBatch.availableOptions.includeTracksMeta,
                    title: '增加的歌曲信息与歌词调整',
                    desc: `包内含 ${inspectedBatch.manifest.tracksMetaCount} 首曲目、封面、收藏与歌词/时间偏移`,
                  },
                  {
                    key: 'includeTrackAudio',
                    available: inspectedBatch.availableOptions.includeTrackAudio,
                    title: '歌曲音频文件本体',
                    desc: `包内含 ${inspectedBatch.manifest.tracksAudioCount} 份音频文件（导入即自动保存到本地曲库）`,
                  },
                  {
                    key: 'includePlaylists',
                    available: inspectedBatch.availableOptions.includePlaylists,
                    title: '增加的播放列表与歌单排序',
                    desc: `包内含 ${inspectedBatch.manifest.playlistsCount} 个歌单`,
                  },
                  {
                    key: 'includeMvTimelines',
                    available: inspectedBatch.availableOptions.includeMvTimelines,
                    title: 'MV 前瞻时间、后段时间与视效调整',
                    desc: `包内含 ${inspectedBatch.manifest.mvTimelinesCount} 条（若对应 MV 尚未导入，将自动暂存并在日后导入该 MV 时自动匹配）`,
                  },
                  {
                    key: 'includeMvVideos',
                    available: inspectedBatch.availableOptions.includeMvVideos,
                    title: 'MV 本地视频文件本体',
                    desc: `包内含 ${inspectedBatch.manifest.mvVideosCount} 个 MV 视频文件`,
                  },
                  {
                    key: 'includeStems',
                    available: inspectedBatch.availableOptions.includeStems,
                    title: 'AI 分离人声与伴奏缓存音轨',
                    desc: `包内含 ${inspectedBatch.manifest.stemsCount} 组分离音轨`,
                  },
                  {
                    key: 'includeAudioSettings',
                    available: inspectedBatch.availableOptions.includeAudioSettings,
                    title: '调整过的音质、DSP 音效与已保存音效方案',
                    desc: inspectedBatch.availableOptions.includeAudioSettings
                      ? `包含 ${
                          inspectedBatch.manifest.savedAudioPresetsCount ?? 0
                        } 套已保存音效方案、7 段均衡器 EQ、环绕声与混响等调整`
                      : '此备份包未包含音质参数或音效方案',
                  },
                  {
                    key: 'includePersonalization',
                    available: inspectedBatch.availableOptions.includePersonalization,
                    title: '调整过的个性化外观与播放偏好',
                    desc: inspectedBatch.manifest.hasPersonalization
                      ? '包含主题流彩、字体、光效波浪、MV UI 淡入淡出时长与播放偏好'
                      : '此备份包未包含个性化偏好',
                  },
                  {
                    key: 'includeAiData',
                    available: inspectedBatch.availableOptions.includeAiData,
                    title: 'AI 智能管理中心配置与任务记录',
                    desc: `包含 ${inspectedBatch.manifest.aiProvidersCount} 个 AI 服务配置、${
                      inspectedBatch.manifest.aiTasksCount
                    } 条任务记录${
                      inspectedBatch.manifest.hasEncryptedAiKeys
                        ? `（内含 ${inspectedBatch.manifest.aiEncryptedKeysCount ?? 0} 把 AES-256-GCM 加密密钥）`
                        : '（保留本机已有密钥）'
                    }`,
                  },
                ] as {
                  key: keyof BackupSelectionOptions;
                  available: boolean;
                  title: string;
                  desc: string;
                }[]
              ).map((item) => (
                <label
                  key={item.key}
                  className={`flex items-start justify-between gap-3 p-3 rounded-xl border ${
                    item.available
                      ? 'bg-white/[0.05] border-white/12 hover:bg-white/[0.08] cursor-pointer'
                      : 'bg-white/[0.02] border-white/5 opacity-45 cursor-not-allowed'
                  }`}
                >
                  <div>
                    <span className="text-xs font-medium text-white block">
                      {item.title}
                    </span>
                    <span className="text-[11px] text-white/55 block mt-0.5 leading-relaxed">
                      {item.desc}
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    disabled={!item.available}
                    checked={item.available && importOptions[item.key]}
                    onChange={(e) =>
                      setImportOptions((prev) => ({
                        ...prev,
                        [item.key]: e.target.checked,
                      }))
                    }
                    className="accent-rose-500 w-4 h-4 mt-0.5 shrink-0"
                  />
                </label>
              ))}
            </div>

            {importOptions.includeAiData && inspectedBatch.manifest.hasEncryptedAiKeys && (
              <div className="rounded-xl bg-emerald-500/10 border border-emerald-400/25 p-3.5 space-y-2">
                <div className="flex items-center gap-2 text-xs font-medium text-emerald-100">
                  <Lock className="w-3.5 h-3.5 text-emerald-300 shrink-0" />
                  <span>
                    此数据包内含 {inspectedBatch.manifest.aiEncryptedKeysCount || ''} 把加密的 AI 密钥
                  </span>
                </div>
                <p className="text-[11px] text-emerald-100/75 leading-relaxed">
                  请输入导出时设置的加密密码以解密并还原密钥到服务端保险库；若留空则仅还原服务商、模型与偏好配置。
                </p>
                <input
                  type="password"
                  value={aiImportPassphrase}
                  onChange={(e) => setAiImportPassphrase(e.target.value)}
                  autoComplete="current-password"
                  placeholder="输入解密密码（留空则跳过还原密钥）"
                  className="w-full sm:max-w-md px-3 py-2 rounded-xl bg-black/35 border border-white/15 text-xs text-white font-mono-tabular outline-none focus:border-white/40"
                />
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/10">
              <span className="text-[11px] text-white/60">
                点击确认后将自动写入本地数据库并即时刷新生效，无需再手动保存。
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={backupBusy}
                  onClick={() => {
                    setInspectedBatch(null);
                    setActiveBackupPanel('none');
                  }}
                  className="px-3.5 py-2 rounded-xl bg-white/8 hover:bg-white/14 text-xs text-white/80 cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={backupBusy || !hasAnyImportSelected}
                  onClick={handleConfirmImportBackup}
                  className="px-4 py-2 rounded-xl text-xs font-semibold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  style={{
                    background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
                  }}
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>确认导入并自动保存</span>
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Deferred / Pending MV Timelines waiting for MV video upload */}
        {pendingMvTimelines.length > 0 && (
          <div className="rounded-2xl bg-white/[0.04] border border-white/12 p-4 space-y-3">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <Clock className="w-4 h-4" style={{ color: activePalette.primary }} />
                <div>
                  <p className="text-xs font-semibold text-white">
                    已暂存 {pendingMvTimelines.length} 条待匹配 MV 前瞻 / 后端时间预设
                  </p>
                  <p className="text-[11px] text-white/55">
                    当您在 MV 剧场中导入对应视频时，将自动对应并恢复前瞻时间与后段尾声时间
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowPendingMvList((v) => !v)}
                className="px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/16 text-xs text-white flex items-center gap-1 cursor-pointer"
              >
                <span>{showPendingMvList ? '收起列表' : '查看待匹配预设'}</span>
                {showPendingMvList ? (
                  <ChevronUp className="w-3.5 h-3.5" />
                ) : (
                  <ChevronDown className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            {showPendingMvList && (
              <div className="space-y-2 max-h-60 overflow-y-auto lumina-scroll pr-1">
                {pendingMvTimelines.map((p) => (
                  <div
                    key={p.id}
                    className="flex items-center justify-between gap-3 p-3 rounded-xl bg-black/25 border border-white/10"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-white truncate">
                        {p.mvTitle || p.fileName || 'MV 预设'}
                        {p.trackTitle ? ` · 对应歌曲「${p.trackTitle}」` : ''}
                      </p>
                      <p className="text-[11px] text-white/60 mt-0.5 font-mono-tabular">
                        前瞻：{p.timeline.introEnabled ? `${p.timeline.introEndSec}s` : '关闭'}
                        {' · '}
                        后段：
                        {p.timeline.outroEnabled
                          ? p.timeline.outroEndSec
                            ? `${p.timeline.outroEndSec}s`
                            : '至视频末尾'
                          : '关闭'}
                        {p.timeline.midBreaks?.length
                          ? ` · 间奏断点 ${p.timeline.midBreaks.length} 处`
                          : ''}
                        {p.fileName ? ` · 文件：${p.fileName}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await confirmDanger({
                          title: '删除暂存 MV 预设',
                          message: `确定要删除待匹配的 MV 前瞻/后端时间预设「${p.mvTitle || p.fileName || 'MV 预设'}」吗？`,
                          detail: '删除后，后续导入对应 MV 视频时将不再自动匹配此时间轴预设。',
                          confirmLabel: '确认删除',
                          tone: 'danger',
                        });
                        if (!ok) return;
                        await removePendingMvTimeline(p.id);
                      }}
                      className="p-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/30 text-rose-200 cursor-pointer shrink-0"
                      title="删除此暂存预设"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        </div>
        )}
      </section>
    </div>
  );
};
