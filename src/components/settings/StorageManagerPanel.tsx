import React, { useCallback, useEffect, useState } from 'react';
import {
  Bot,
  ChevronDown,
  Clapperboard,
  Film,
  ListMusic,
  Music,
  RefreshCw,
  Scissors,
  Trash2,
  UserCircle2,
} from 'lucide-react';
import { useConfirmDialog } from '../../context/ConfirmDialogContext';
import {
  clearAiTasks,
  clearAllArtistAvatars,
  clearAllMvExportData,
  clearAllMvs,
  clearPlaylistsStore,
  clearStemsStore,
  clearTracksStore,
  deleteAiTaskById,
  deleteArtistAvatar,
  deleteMvById,
  deleteMvExportResultAndCheckpoints,
  deletePlaylistById,
  deleteTrackById,
  deleteTrackStems,
  getDetailedStorageBreakdown,
  StorageCategoryBreakdown,
  StorageCategoryId,
  StorageSubItem,
} from '../../services/storage';
import { formatFileSize } from '../../utils/constants';

interface StorageManagerPanelProps {
  accentColor: string;
  secondaryColor: string;
  onDataChanged: () => Promise<void> | void;
  showToast: (msg: string) => void;
}

const CATEGORY_ICON: Record<StorageCategoryId, React.FC<{ className?: string; style?: React.CSSProperties }>> = {
  mvExports: Clapperboard,
  mvs: Film,
  audio: Music,
  stems: Scissors,
  playlists: ListMusic,
  avatars: UserCircle2,
  aiTasks: Bot,
};

export const StorageManagerPanel: React.FC<StorageManagerPanelProps> = ({
  accentColor,
  secondaryColor,
  onDataChanged,
  showToast,
}) => {
  const { confirmDanger } = useConfirmDialog();
  const [categories, setCategories] = useState<StorageCategoryBreakdown[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    mvExports: true,
    mvs: false,
    audio: false,
    stems: false,
    playlists: false,
    avatars: false,
    aiTasks: false,
  });

  const loadBreakdown = useCallback(async () => {
    setLoading(true);
    try {
      const data = await getDetailedStorageBreakdown();
      setCategories(data);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBreakdown();
  }, [loadBreakdown]);

  const totalBreakdownBytes = categories.reduce((sum, c) => sum + c.totalBytes, 0);

  const toggleCategory = (id: StorageCategoryId) => {
    setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleDeleteCategory = async (cat: StorageCategoryBreakdown) => {
    if (cat.itemCount === 0 && cat.totalBytes === 0) return;
    const confirmed = await confirmDanger({
      title: `清空「${cat.title}」`,
      message: `确定要删除该大类下的全部 ${cat.itemCount} 项数据（共约 ${formatFileSize(
        cat.totalBytes
      )}）吗？此操作不可撤销。`,
      confirmLabel: '确认删除整类',
      tone: 'danger',
    });
    if (!confirmed) return;

    setBusyKey(`cat:${cat.id}`);
    try {
      switch (cat.id) {
        case 'mvExports':
          await clearAllMvExportData();
          break;
        case 'mvs':
          await clearAllMvs();
          break;
        case 'audio':
          await clearTracksStore();
          break;
        case 'stems':
          await clearStemsStore();
          break;
        case 'playlists':
          await clearPlaylistsStore();
          break;
        case 'avatars':
          await clearAllArtistAvatars();
          break;
        case 'aiTasks':
          await clearAiTasks();
          break;
      }
      showToast(`已清空「${cat.title}」`);
      await loadBreakdown();
      await onDataChanged();
    } finally {
      setBusyKey(null);
    }
  };

  const handleDeleteSubItem = async (
    cat: StorageCategoryBreakdown,
    item: StorageSubItem
  ) => {
    const confirmed = await confirmDanger({
      title: '删除此项缓存',
      message: `确定要删除「${item.label}」（${formatFileSize(item.sizeBytes)}）吗？此操作不可撤销。`,
      confirmLabel: '确认删除',
      tone: 'danger',
    });
    if (!confirmed) return;

    setBusyKey(`item:${cat.id}:${item.id}`);
    try {
      switch (cat.id) {
        case 'mvExports':
          await deleteMvExportResultAndCheckpoints(item.id);
          break;
        case 'mvs':
          await deleteMvById(item.id);
          break;
        case 'audio':
          await deleteTrackById(item.id);
          break;
        case 'stems':
          await deleteTrackStems(item.id);
          break;
        case 'playlists':
          await deletePlaylistById(item.id);
          break;
        case 'avatars':
          await deleteArtistAvatar(item.id);
          break;
        case 'aiTasks':
          await deleteAiTaskById(item.id);
          break;
      }
      showToast(`已删除「${item.label}」`);
      await loadBreakdown();
      await onDataChanged();
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-3 pt-3 border-t border-white/10">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white">分类存储明细与按需清理</h3>
          <p className="text-[11px] text-white/55 mt-0.5">
            点击任意大类可展开查看子类占用明细，支持单独删除某一子项或清空整类（包含 MV + 歌词 + 专辑融合导出视频）
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadBreakdown()}
          disabled={loading}
          className="px-3 py-1.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.12] border border-white/12 text-xs text-white/80 hover:text-white flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>重新扫描</span>
        </button>
      </div>

      {/* Category Share Bar */}
      {totalBreakdownBytes > 0 && (
        <div className="w-full h-2 rounded-full bg-white/8 overflow-hidden flex">
          {categories.map((cat, idx) => {
            if (cat.totalBytes <= 0) return null;
            const widthPct = Math.max(1.5, (cat.totalBytes / totalBreakdownBytes) * 100);
            const opacity = Math.max(0.35, 1 - idx * 0.14);
            return (
              <div
                key={cat.id}
                title={`${cat.title}: ${formatFileSize(cat.totalBytes)}`}
                style={{
                  width: `${widthPct}%`,
                  background:
                    idx % 2 === 0 ? accentColor : secondaryColor,
                  opacity,
                }}
              />
            );
          })}
        </div>
      )}

      {/* Expandable Category Accordions */}
      <div className="space-y-2.5">
        {categories.map((cat) => {
          const Icon = CATEGORY_ICON[cat.id];
          const isOpen = Boolean(expanded[cat.id]);
          const sharePct =
            totalBreakdownBytes > 0
              ? ((cat.totalBytes / totalBreakdownBytes) * 100).toFixed(1)
              : '0.0';
          const isCatBusy = busyKey === `cat:${cat.id}`;

          return (
            <div
              key={cat.id}
              className="rounded-2xl bg-black/25 border border-white/10 overflow-hidden"
            >
              <div className="flex items-center justify-between gap-3 px-4 py-3">
                <button
                  type="button"
                  onClick={() => toggleCategory(cat.id)}
                  className="flex-1 min-w-0 flex items-center gap-3 text-left cursor-pointer"
                >
                  <div
                    className="w-8 h-8 rounded-xl flex items-center justify-center shrink-0 bg-white/[0.06]"
                    style={{ color: accentColor }}
                  >
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="text-xs sm:text-sm font-semibold text-white truncate">
                        {cat.title}
                      </span>
                      <span className="text-[11px] text-white/45 font-mono-tabular">
                        {cat.itemCount} 项
                      </span>
                    </div>
                    <p className="text-[11px] text-white/45 truncate mt-0.5">
                      {cat.description}
                    </p>
                  </div>
                  <div className="text-right shrink-0 pr-1">
                    <p className="text-xs font-semibold text-white font-mono-tabular">
                      {formatFileSize(cat.totalBytes)}
                    </p>
                    <p className="text-[10px] text-white/45 font-mono-tabular">
                      {sharePct}%
                    </p>
                  </div>
                  <ChevronDown
                    className={`w-4 h-4 text-white/50 shrink-0 transition-transform duration-200 ${
                      isOpen ? 'rotate-180' : ''
                    }`}
                  />
                </button>

                <button
                  type="button"
                  disabled={cat.itemCount === 0 || isCatBusy}
                  onClick={() => void handleDeleteCategory(cat)}
                  className="shrink-0 px-2.5 py-1.5 rounded-xl bg-rose-500/12 hover:bg-rose-500/24 border border-rose-400/20 text-[11px] font-medium text-rose-200 flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-35 disabled:cursor-not-allowed"
                  title={`删除全部「${cat.title}」`}
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">{isCatBusy ? '删除中…' : '清空大类'}</span>
                </button>
              </div>

              {isOpen && (
                <div className="border-t border-white/8 bg-black/20 px-4 py-2.5 max-h-64 overflow-y-auto lumina-scroll">
                  {cat.items.length === 0 ? (
                    <p className="text-xs text-white/40 py-2 text-center">
                      暂无已保存的项目
                    </p>
                  ) : (
                    <div className="divide-y divide-white/[0.06]">
                      {cat.items.map((item) => {
                        const isItemBusy = busyKey === `item:${cat.id}:${item.id}`;
                        return (
                          <div
                            key={`${cat.id}-${item.id}`}
                            className="flex items-center justify-between gap-3 py-2"
                          >
                            <div className="min-w-0 flex-1">
                              <p className="text-xs font-medium text-white/90 truncate">
                                {item.label}
                              </p>
                              <p className="text-[11px] text-white/45 truncate mt-0.5">
                                {item.meta}
                              </p>
                            </div>

                            <span className="text-xs text-white/75 font-mono-tabular shrink-0">
                              {formatFileSize(item.sizeBytes)}
                            </span>

                            <button
                              type="button"
                              disabled={isItemBusy}
                              onClick={() => void handleDeleteSubItem(cat, item)}
                              className="shrink-0 p-1.5 rounded-lg bg-white/[0.05] hover:bg-rose-500/25 text-white/55 hover:text-rose-200 transition-colors cursor-pointer disabled:opacity-40"
                              title={`删除「${item.label}」`}
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
