export type WebFontCategory =
  | 'all'
  | 'chinese'
  | 'sans'
  | 'serif'
  | 'display'
  | 'mono';

export interface WebFontEntry {
  family: string;
  label: string;
  category: Exclude<WebFontCategory, 'all'>;
  categoryLabel: string;
  supportsCjk: boolean;
  weights: string;
  fallback: string;
  cssUrl?: string;
  note?: string;
}

export interface CustomGlobalFontSetting {
  family: string;
  label?: string;
  category?: string;
  cssUrl?: string;
  fallback?: string;
}

export const WEB_FONT_CATEGORIES: { id: WebFontCategory; label: string }[] = [
  { id: 'all', label: '全部字体' },
  { id: 'chinese', label: '中文字体' },
  { id: 'sans', label: '无衬线现代' },
  { id: 'serif', label: '优雅衬线' },
  { id: 'display', label: '艺术 / 手写' },
  { id: 'mono', label: '等宽极客' },
];

export const CURATED_WEB_FONTS: WebFontEntry[] = [
  {
    family: 'Noto Sans SC',
    label: '思源黑体',
    category: 'chinese',
    categoryLabel: '中文字体',
    supportsCjk: true,
    weights: '300;400;500;600;700',
    fallback: '"PingFang SC", "Microsoft YaHei", sans-serif',
    note: '现代均衡，清晰百搭',
  },
  {
    family: 'Noto Serif SC',
    label: '思源宋体',
    category: 'chinese',
    categoryLabel: '中文字体',
    supportsCjk: true,
    weights: '300;400;500;600;700',
    fallback: '"Songti SC", "SimSun", serif',
    note: '杂志诗意，歌词质感极佳',
  },
  {
    family: 'LXGW WenKai',
    label: '霞鹜文楷',
    category: 'chinese',
    categoryLabel: '中文字体',
    supportsCjk: true,
    weights: '400;700',
    fallback: '"Kaiti SC", "PingFang SC", serif',
    cssUrl:
      'https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1.7.0/style.css',
    note: '温润耐看，全网高口碑中文楷体',
  },
  {
    family: 'ZCOOL XiaoWei',
    label: '站酷小薇体',
    category: 'chinese',
    categoryLabel: '中文字体',
    supportsCjk: true,
    weights: '400',
    fallback: '"Songti SC", serif',
    note: '秀气复古，文艺抒情',
  },
  {
    family: 'ZCOOL QingKe HuangYou',
    label: '站酷庆科黄油体',
    category: 'chinese',
    categoryLabel: '中文字体',
    supportsCjk: true,
    weights: '400',
    fallback: '"PingFang SC", sans-serif',
    note: '圆润醒目，潮流标题感',
  },
  {
    family: 'ZCOOL KuaiLe',
    label: '站酷快乐体',
    category: 'chinese',
    categoryLabel: '中文字体',
    supportsCjk: true,
    weights: '400',
    fallback: '"PingFang SC", sans-serif',
    note: '俏皮活泼，轻松氛围',
  },
  {
    family: 'Ma Shan Zheng',
    label: '马善政毛笔楷书',
    category: 'chinese',
    categoryLabel: '中文字体',
    supportsCjk: true,
    weights: '400',
    fallback: '"Kaiti SC", "KaiTi", serif',
    note: '国风手写，古风韵味',
  },
  {
    family: 'Long Cang',
    label: '龙藏体',
    category: 'chinese',
    categoryLabel: '中文字体',
    supportsCjk: true,
    weights: '400',
    fallback: '"Kaiti SC", "KaiTi", serif',
    note: '潇洒行书，张力十足',
  },
  {
    family: 'Zhi Mang Xing',
    label: '志芒星体',
    category: 'chinese',
    categoryLabel: '中文字体',
    supportsCjk: true,
    weights: '400',
    fallback: '"Kaiti SC", serif',
    note: '灵动手写，抒情慢歌',
  },
  {
    family: 'Liu Jian Mao Cao',
    label: '刘建毛草',
    category: 'chinese',
    categoryLabel: '中文字体',
    supportsCjk: true,
    weights: '400',
    fallback: '"Kaiti SC", serif',
    note: '狂放草书，个性表达',
  },
  {
    family: 'Plus Jakarta Sans',
    label: 'Plus Jakarta Sans',
    category: 'sans',
    categoryLabel: '无衬线现代',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '几何灵动，现代界面首选',
  },
  {
    family: 'Outfit',
    label: 'Outfit',
    category: 'sans',
    categoryLabel: '无衬线现代',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '干净圆润，大标题通透',
  },
  {
    family: 'DM Sans',
    label: 'DM Sans',
    category: 'sans',
    categoryLabel: '无衬线现代',
    supportsCjk: false,
    weights: '400;500;700',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '低对比柔和，舒适耐看',
  },
  {
    family: 'Manrope',
    label: 'Manrope',
    category: 'sans',
    categoryLabel: '无衬线现代',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '圆滑现代，欧美流行感',
  },
  {
    family: 'Sora',
    label: 'Sora',
    category: 'sans',
    categoryLabel: '无衬线现代',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '科技时尚，字面宽阔',
  },
  {
    family: 'Poppins',
    label: 'Poppins',
    category: 'sans',
    categoryLabel: '无衬线现代',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '经典几何圆体，饱满大气',
  },
  {
    family: 'Montserrat',
    label: 'Montserrat',
    category: 'sans',
    categoryLabel: '无衬线现代',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '海报级张力，专辑封面常用',
  },
  {
    family: 'Raleway',
    label: 'Raleway',
    category: 'sans',
    categoryLabel: '无衬线现代',
    supportsCjk: false,
    weights: '300;400;500;600;700',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '纤细优雅，轻盈呼吸感',
  },
  {
    family: 'Quicksand',
    label: 'Quicksand',
    category: 'sans',
    categoryLabel: '无衬线现代',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '圆角亲和，清新治愈',
  },
  {
    family: 'Nunito',
    label: 'Nunito',
    category: 'sans',
    categoryLabel: '无衬线现代',
    supportsCjk: false,
    weights: '400;600;700',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '柔和圆润，视觉友好',
  },
  {
    family: 'Urbanist',
    label: 'Urbanist',
    category: 'sans',
    categoryLabel: '无衬线现代',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '都市轻奢，节奏感强',
  },
  {
    family: 'Rubik',
    label: 'Rubik',
    category: 'sans',
    categoryLabel: '无衬线现代',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '微圆角方形，活泼干净',
  },
  {
    family: 'Work Sans',
    label: 'Work Sans',
    category: 'sans',
    categoryLabel: '无衬线现代',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '屏幕阅读优化，简洁大方',
  },
  {
    family: 'Playfair Display',
    label: 'Playfair Display',
    category: 'serif',
    categoryLabel: '优雅衬线',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"Noto Serif SC", "Songti SC", serif',
    note: '高对比杂志感，极具氛围',
  },
  {
    family: 'Fraunces',
    label: 'Fraunces',
    category: 'serif',
    categoryLabel: '优雅衬线',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"Noto Serif SC", "Songti SC", serif',
    note: '温润软衬线，复古唱片味',
  },
  {
    family: 'Cormorant Garamond',
    label: 'Cormorant Garamond',
    category: 'serif',
    categoryLabel: '优雅衬线',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"Noto Serif SC", "Songti SC", serif',
    note: '法式古典浪漫，纤细迷人',
  },
  {
    family: 'Lora',
    label: 'Lora',
    category: 'serif',
    categoryLabel: '优雅衬线',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"Noto Serif SC", "Songti SC", serif',
    note: '书写笔触感，叙事歌词绝配',
  },
  {
    family: 'Merriweather',
    label: 'Merriweather',
    category: 'serif',
    categoryLabel: '优雅衬线',
    supportsCjk: false,
    weights: '400;700',
    fallback: '"Noto Serif SC", "Songti SC", serif',
    note: '厚重扎实，经典耐读',
  },
  {
    family: 'Cinzel',
    label: 'Cinzel',
    category: 'serif',
    categoryLabel: '优雅衬线',
    supportsCjk: false,
    weights: '400;600;700',
    fallback: '"Noto Serif SC", "Songti SC", serif',
    note: '史诗感大写衬线，电影配乐',
  },
  {
    family: 'EB Garamond',
    label: 'EB Garamond',
    category: 'serif',
    categoryLabel: '优雅衬线',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"Noto Serif SC", "Songti SC", serif',
    note: '人文典雅，书卷气息',
  },
  {
    family: 'Libre Baskerville',
    label: 'Libre Baskerville',
    category: 'serif',
    categoryLabel: '优雅衬线',
    supportsCjk: false,
    weights: '400;700',
    fallback: '"Noto Serif SC", "Songti SC", serif',
    note: '英伦出版风，醒目庄重',
  },
  {
    family: 'Syne',
    label: 'Syne',
    category: 'display',
    categoryLabel: '艺术 / 手写',
    supportsCjk: false,
    weights: '500;600;700;800',
    fallback: '"PingFang SC", "Noto Sans SC", sans-serif',
    note: '先锋艺术感，独立音乐风',
  },
  {
    family: 'Bebas Neue',
    label: 'Bebas Neue',
    category: 'display',
    categoryLabel: '艺术 / 手写',
    supportsCjk: false,
    weights: '400',
    fallback: '"PingFang SC", sans-serif',
    note: '修长海报大写，力量十足',
  },
  {
    family: 'Oswald',
    label: 'Oswald',
    category: 'display',
    categoryLabel: '艺术 / 手写',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"PingFang SC", sans-serif',
    note: '紧凑有力，舞台视觉风',
  },
  {
    family: 'Abril Fatface',
    label: 'Abril Fatface',
    category: 'display',
    categoryLabel: '艺术 / 手写',
    supportsCjk: false,
    weights: '400',
    fallback: '"Noto Serif SC", serif',
    note: '复古海报粗衬线，戏剧感',
  },
  {
    family: 'Righteous',
    label: 'Righteous',
    category: 'display',
    categoryLabel: '艺术 / 手写',
    supportsCjk: false,
    weights: '400',
    fallback: '"PingFang SC", sans-serif',
    note: '复古霓虹感，合成器浪潮',
  },
  {
    family: 'Comfortaa',
    label: 'Comfortaa',
    category: 'display',
    categoryLabel: '艺术 / 手写',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"PingFang SC", sans-serif',
    note: '极圆几何，梦幻柔和',
  },
  {
    family: 'Pacifico',
    label: 'Pacifico',
    category: 'display',
    categoryLabel: '艺术 / 手写',
    supportsCjk: false,
    weights: '400',
    fallback: '"Kaiti SC", cursive',
    note: '美式复古连笔，夏日海风',
  },
  {
    family: 'Dancing Script',
    label: 'Dancing Script',
    category: 'display',
    categoryLabel: '艺术 / 手写',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"Kaiti SC", cursive',
    note: '优雅手写花体，浪漫氛围',
  },
  {
    family: 'Caveat',
    label: 'Caveat',
    category: 'display',
    categoryLabel: '艺术 / 手写',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"Kaiti SC", cursive',
    note: '随性日记手写，真实自然',
  },
  {
    family: 'JetBrains Mono',
    label: 'JetBrains Mono',
    category: 'mono',
    categoryLabel: '等宽极客',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"Noto Sans SC", monospace',
    note: '清晰锐利，时间轴参数绝佳',
  },
  {
    family: 'Fira Code',
    label: 'Fira Code',
    category: 'mono',
    categoryLabel: '等宽极客',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"Noto Sans SC", monospace',
    note: '经典连字等宽，极客风格',
  },
  {
    family: 'Space Mono',
    label: 'Space Mono',
    category: 'mono',
    categoryLabel: '等宽极客',
    supportsCjk: false,
    weights: '400;700',
    fallback: '"Noto Sans SC", monospace',
    note: '太空复古机械感，辨识度高',
  },
  {
    family: 'IBM Plex Mono',
    label: 'IBM Plex Mono',
    category: 'mono',
    categoryLabel: '等宽极客',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"Noto Sans SC", monospace',
    note: '冷峻工业风，克制专业',
  },
  {
    family: 'Source Code Pro',
    label: 'Source Code Pro',
    category: 'mono',
    categoryLabel: '等宽极客',
    supportsCjk: false,
    weights: '400;500;600;700',
    fallback: '"Noto Sans SC", monospace',
    note: '均衡舒适，长时间浏览不累',
  },
];

const loadedFamilies = new Set<string>();
const pendingLoads = new Map<string, Promise<boolean>>();

export function buildGoogleFontsCssUrl(
  family: string,
  weights = '400;500;600;700'
): string {
  const cleanFamily = family.trim().replace(/\s+/g, '+');
  const encodedWeights = encodeURIComponent(weights).replace(/%3B/gi, ';');
  return `https://fonts.googleapis.com/css2?family=${cleanFamily}:wght@${encodedWeights}&display=swap`;
}

export function buildGlobalFontStack(font: CustomGlobalFontSetting): string {
  const safeFamily = font.family.replace(/["']/g, '').trim();
  const fallback =
    font.fallback || '"PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
  return `"${safeFamily}", ${fallback}`;
}

export async function loadWebFontStylesheet(
  family: string,
  options?: { cssUrl?: string; weights?: string; timeoutMs?: number }
): Promise<boolean> {
  const clean = family.trim();
  if (!clean) return false;
  if (loadedFamilies.has(clean)) return true;

  const existingPromise = pendingLoads.get(clean);
  if (existingPromise) return existingPromise;

  const href =
    options?.cssUrl ||
    buildGoogleFontsCssUrl(clean, options?.weights || '400;500;600;700');

  const promise = new Promise<boolean>((resolve) => {
    const existingLink = document.querySelector(
      `link[data-lumina-web-font="${CSS.escape(clean)}"]`
    ) as HTMLLinkElement | null;

    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (ok) loadedFamilies.add(clean);
      pendingLoads.delete(clean);
      resolve(ok);
    };

    const timer = window.setTimeout(() => {
      finish(true);
    }, options?.timeoutMs ?? 4500);

    const onLoad = () => {
      window.clearTimeout(timer);
      if (document.fonts && typeof document.fonts.load === 'function') {
        document.fonts
          .load(`16px "${clean.replace(/["']/g, '')}"`)
          .catch(() => {})
          .finally(() => finish(true));
      } else {
        finish(true);
      }
    };

    const onError = () => {
      window.clearTimeout(timer);
      finish(false);
    };

    if (existingLink) {
      if (existingLink.sheet) {
        onLoad();
      } else {
        existingLink.addEventListener('load', onLoad, { once: true });
        existingLink.addEventListener('error', onError, { once: true });
      }
      return;
    }

    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    link.setAttribute('data-lumina-web-font', clean);
    link.addEventListener('load', onLoad, { once: true });
    link.addEventListener('error', onError, { once: true });
    document.head.appendChild(link);
  });

  pendingLoads.set(clean, promise);
  return promise;
}
