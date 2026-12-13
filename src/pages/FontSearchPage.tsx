import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Globe,
  Loader2,
  RotateCcw,
  Search,
  Sparkles,
  Type,
  X,
} from 'lucide-react';
import { useMusic } from '../context/MusicContext';
import {
  CURATED_WEB_FONTS,
  WEB_FONT_CATEGORIES,
  WebFontCategory,
  WebFontEntry,
  buildGlobalFontStack,
  loadWebFontStylesheet,
} from '../utils/webFonts';

const DEFAULT_PREVIEW_SAMPLE = '星河滚烫，你是人间理想 · Lights Will Guide You Home';

interface FontPreviewCardProps {
  font: WebFontEntry;
  previewText: string;
  isActive: boolean;
  isApplying: boolean;
  accentPrimary: string;
  onApply: (font: WebFontEntry) => void;
}

const FontPreviewCard: React.FC<FontPreviewCardProps> = React.memo(
  ({ font, previewText, isActive, isApplying, accentPrimary, onApply }) => {
    const cardRef = useRef<HTMLDivElement | null>(null);
    const [loaded, setLoaded] = useState(false);

    useEffect(() => {
      const el = cardRef.current;
      if (!el) return;
      let cancelled = false;

      const triggerLoad = () => {
        loadWebFontStylesheet(font.family, {
          cssUrl: font.cssUrl,
          weights: font.weights,
          timeoutMs: 5000,
        }).then(() => {
          if (!cancelled) setLoaded(true);
        });
      };

      if (typeof IntersectionObserver === 'undefined') {
        triggerLoad();
        return () => {
          cancelled = true;
        };
      }

      const io = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            io.disconnect();
            triggerLoad();
          }
        },
        { rootMargin: '180px 0px' }
      );
      io.observe(el);

      return () => {
        cancelled = true;
        io.disconnect();
      };
    }, [font.family, font.cssUrl, font.weights]);

    const fontStack = buildGlobalFontStack({
      family: font.family,
      fallback: font.fallback,
    });

    return (
      <div
        ref={cardRef}
        className={`rounded-2xl p-4 sm:p-5 border flex flex-col justify-between gap-4 transition-colors ${
          isActive
            ? 'bg-white/[0.11] border-rose-400/55 shadow-lg'
            : 'bg-white/[0.045] hover:bg-white/[0.075] border-white/10'
        }`}
        style={{ contain: 'layout style' }}
      >
        <div className="space-y-3 min-w-0">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-sm sm:text-base font-semibold text-white truncate">
                  {font.label === font.family
                    ? font.family
                    : `${font.label} · ${font.family}`}
                </h3>
                {isActive && (
                  <span className="text-[11px] font-medium text-rose-200 shrink-0">
                    · 当前全局使用中
                  </span>
                )}
              </div>
              <p className="mt-1 text-[11px] text-white/55 truncate">
                {font.categoryLabel} · {font.supportsCjk ? '中 / 英' : '英文拉丁'}
                {font.note ? ` · ${font.note}` : ''}
              </p>
            </div>
          </div>

          <div className="rounded-xl bg-black/25 border border-white/8 px-3.5 py-4 min-h-[84px] flex flex-col justify-center overflow-hidden">
            <p
              className="text-lg sm:text-xl leading-snug text-white/95 break-words"
              style={{
                fontFamily: fontStack,
                opacity: loaded ? 1 : 0.72,
                transition: 'opacity 240ms ease-out',
              }}
            >
              {previewText || DEFAULT_PREVIEW_SAMPLE}
            </p>
            <p
              className="text-xs text-white/48 mt-2 truncate"
              style={{ fontFamily: fontStack }}
            >
              ABCDEFGHIJKLMNOPQRSTUVWXYZ · 0123456789
            </p>
          </div>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <span className="text-[11px] text-white/40 truncate">
            {loaded ? '字体已就绪' : '滚动加载预览中…'}
          </span>
          <button
            type="button"
            disabled={isApplying || isActive}
            onClick={() => onApply(font)}
            className={`px-3.5 py-2 rounded-xl text-xs font-medium flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer disabled:cursor-default ${
              isActive
                ? 'bg-white/12 text-white/75 border border-white/15'
                : 'text-white shadow-md hover:brightness-110 active:scale-[0.98]'
            }`}
            style={isActive ? undefined : { background: accentPrimary }}
          >
            {isApplying ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>应用中…</span>
              </>
            ) : isActive ? (
              <>
                <Check className="w-3.5 h-3.5" />
                <span>已应用全局</span>
              </>
            ) : (
              <>
                <Sparkles className="w-3.5 h-3.5" />
                <span>应用到全局</span>
              </>
            )}
          </button>
        </div>
      </div>
    );
  }
);

export const FontSearchPage: React.FC = () => {
  const {
    personalization,
    updatePersonalization,
    activePalette,
    currentTrack,
    showToast,
  } = useMusic();

  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<WebFontCategory>('all');
  const [previewInput, setPreviewInput] = useState('');
  const [applyingFamily, setApplyingFamily] = useState<string | null>(null);
  const [onlineLoading, setOnlineLoading] = useState(false);
  const [customEntries, setCustomEntries] = useState<WebFontEntry[]>([]);

  const activeGlobalFont = personalization.customGlobalFont || null;

  const effectivePreviewText = useMemo(() => {
    if (previewInput.trim()) return previewInput.trim();
    if (currentTrack?.title) {
      return currentTrack.artist
        ? `${currentTrack.title} — ${currentTrack.artist} · 星河万里`
        : `${currentTrack.title} · 星河万里`;
    }
    return DEFAULT_PREVIEW_SAMPLE;
  }, [previewInput, currentTrack]);

  const allFonts = useMemo(
    () => [...customEntries, ...CURATED_WEB_FONTS],
    [customEntries]
  );

  const filteredFonts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return allFonts.filter((font) => {
      if (category !== 'all' && font.category !== category) return false;
      if (!q) return true;
      return (
        font.family.toLowerCase().includes(q) ||
        font.label.toLowerCase().includes(q) ||
        font.categoryLabel.toLowerCase().includes(q) ||
        (font.note && font.note.toLowerCase().includes(q))
      );
    });
  }, [allFonts, category, query]);

  const exactMatchExists = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return allFonts.some((f) => f.family.toLowerCase() === q);
  }, [allFonts, query]);

  const handleApplyFont = async (font: WebFontEntry) => {
    setApplyingFamily(font.family);
    try {
      const ok = await loadWebFontStylesheet(font.family, {
        cssUrl: font.cssUrl,
        weights: font.weights,
        timeoutMs: 6000,
      });
      await updatePersonalization({
        customGlobalFont: {
          family: font.family,
          label: font.label,
          category: font.categoryLabel,
          cssUrl: font.cssUrl,
          fallback: font.fallback,
        },
      });
      if (ok) {
        showToast(`已将全局字体切换为「${font.label}」`);
      } else {
        showToast(`已切换为「${font.label}」，若网络受限将自动回退系统字体`);
      }
    } finally {
      setApplyingFamily(null);
    }
  };

  const handleLoadOnlineFont = async () => {
    const family = query.trim();
    if (!family || onlineLoading) return;
    setOnlineLoading(true);
    try {
      const ok = await loadWebFontStylesheet(family, {
        weights: '300;400;500;600;700',
        timeoutMs: 6000,
      });
      if (!ok) {
        showToast(`未在 Google Fonts 找到「${family}」，请检查字体英文名称`);
        return;
      }
      const entry: WebFontEntry = {
        family,
        label: family,
        category: 'sans',
        categoryLabel: '在线搜索字体',
        supportsCjk:
          /sc|tc|jp|kr|cjk|noto|zcool|ma shan|long cang|zhi mang|liu jian/i.test(
            family
          ),
        weights: '300;400;500;600;700',
        fallback: '"PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif',
        note: '来自 Google Fonts 在线加载',
      };
      setCustomEntries((prev) =>
        prev.some((item) => item.family.toLowerCase() === family.toLowerCase())
          ? prev
          : [entry, ...prev]
      );
      setCategory('all');
      showToast(`已从网络载入字体「${family}」，点击即可应用到全局`);
    } finally {
      setOnlineLoading(false);
    }
  };

  const handleResetDefault = async () => {
    await updatePersonalization({ customGlobalFont: null });
    showToast('已恢复默认全局字体');
  };

  return (
    <div className="w-full max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 pb-24 space-y-6">
      <header className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2.5">
            <div
              className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 shadow-lg"
              style={{
                background: `linear-gradient(135deg, ${activePalette.primary}, ${activePalette.secondary})`,
              }}
            >
              <Type className="w-5 h-5 text-white" />
            </div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
              字体搜索
            </h1>
          </div>
          <p className="text-xs sm:text-sm text-white/60">
            浏览全部精选字体或直接从 Google Fonts 在线搜集加载任意字体，一键应用到全局界面与歌词
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {activeGlobalFont ? (
            <>
              <span className="text-xs text-white/75">
                当前全局：
                <strong className="text-white font-semibold ml-1">
                  {activeGlobalFont.label || activeGlobalFont.family}
                </strong>
              </span>
              <button
                type="button"
                onClick={handleResetDefault}
                className="px-3.5 py-2 rounded-xl bg-white/[0.08] hover:bg-white/[0.15] border border-white/15 text-xs font-medium text-white/85 hover:text-white flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>恢复默认</span>
              </button>
            </>
          ) : (
            <span className="text-xs text-white/55">当前使用默认系统字体组合</span>
          )}
        </div>
      </header>

      <section className="rounded-3xl bg-white/[0.05] border border-white/10 p-4 sm:p-5 space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-7 relative">
            <Search className="w-4 h-4 text-white/45 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && query.trim() && !exactMatchExists) {
                  void handleLoadOnlineFont();
                }
              }}
              placeholder="搜索字体名称（如 思源宋体、Outfit、Playfair Display、Caveat…）"
              className="w-full h-11 pl-10 pr-9 rounded-2xl bg-black/30 border border-white/12 text-sm text-white placeholder:text-white/40 focus:outline-none focus:border-white/35"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="清空搜索"
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-lg text-white/50 hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="md:col-span-5 relative">
            <input
              type="text"
              value={previewInput}
              onChange={(e) => setPreviewInput(e.target.value)}
              placeholder="自定义预览文字（留空则使用当前歌曲）"
              className="w-full h-11 px-4 rounded-2xl bg-black/30 border border-white/12 text-sm text-white placeholder:text-white/40 focus:outline-none focus:border-white/35"
            />
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {WEB_FONT_CATEGORIES.map((cat) => {
            const active = category === cat.id;
            const count =
              cat.id === 'all'
                ? allFonts.length
                : allFonts.filter((f) => f.category === cat.id).length;
            return (
              <button
                key={cat.id}
                type="button"
                onClick={() => setCategory(cat.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-white/16 border-white/30 text-white'
                    : 'bg-white/[0.04] border-white/10 text-white/65 hover:text-white hover:bg-white/[0.08]'
                }`}
              >
                {cat.label}
                <span className="ml-1.5 text-[10px] opacity-65 tabular-nums">
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {query.trim().length > 0 && !exactMatchExists && (
          <div className="rounded-2xl bg-rose-500/10 border border-rose-400/25 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs sm:text-sm text-white/90 min-w-0">
              <Globe className="w-4 h-4 text-rose-300 shrink-0" />
              <span className="truncate">
                尝试从网络 Google Fonts 搜索并加载「<strong>{query.trim()}</strong>」
              </span>
            </div>
            <button
              type="button"
              onClick={handleLoadOnlineFont}
              disabled={onlineLoading}
              className="px-4 py-2 rounded-xl text-xs font-medium text-white flex items-center justify-center gap-1.5 shrink-0 cursor-pointer hover:brightness-110 disabled:opacity-60"
              style={{ background: activePalette.primary }}
            >
              {onlineLoading ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>加载中…</span>
                </>
              ) : (
                <>
                  <Globe className="w-3.5 h-3.5" />
                  <span>从网上加载</span>
                </>
              )}
            </button>
          </div>
        )}
      </section>

      {filteredFonts.length === 0 ? (
        <div className="rounded-3xl bg-white/[0.03] border border-white/10 py-14 px-6 text-center space-y-3">
          <p className="text-sm text-white/65">
            本地精选库中未匹配到「{query.trim()}」
          </p>
          <p className="text-xs text-white/45">
            可点击上方“从网上加载”直接从 Google Fonts 拉取任意英文字体并应用到全局
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filteredFonts.map((font) => (
            <FontPreviewCard
              key={font.family}
              font={font}
              previewText={effectivePreviewText}
              isActive={
                activeGlobalFont?.family.toLowerCase() ===
                font.family.toLowerCase()
              }
              isApplying={applyingFamily === font.family}
              accentPrimary={activePalette.primary}
              onApply={handleApplyFont}
            />
          ))}
        </div>
      )}
    </div>
  );
};
