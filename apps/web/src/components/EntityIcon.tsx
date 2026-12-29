import type { CSSProperties } from 'react';
import {
  AlertTriangle,
  Award,
  Banknote,
  BookOpen,
  Briefcase,
  Building2,
  CalendarClock,
  Car,
  Cat,
  Check,
  CheckCircle2,
  CircleDot,
  Clock,
  Coffee,
  Coins,
  Compass,
  CreditCard,
  Dog,
  FileText,
  Film,
  Flame,
  Folder,
  Gamepad2,
  Gem,
  Gift,
  GraduationCap,
  Heart,
  HeartPulse,
  HelpCircle,
  Home,
  Landmark,
  Laptop,
  Layers,
  Leaf,
  Lightbulb,
  Lock,
  MessageSquare,
  Mic,
  Music,
  Paperclip,
  Phone,
  PiggyBank,
  Pin,
  Plane,
  Plus,
  Puzzle,
  Receipt,
  Repeat,
  RotateCcw,
  Scale,
  Scissors,
  Search,
  Shield,
  ShoppingBag,
  ShoppingCart,
  Smartphone,
  Sparkles,
  Star,
  Tag,
  Target,
  TrainFront,
  TrendingUp,
  Tv,
  Users,
  Utensils,
  Wallet,
  Wrench,
  Zap,
  type LucideIcon,
} from 'lucide-react';

export type VectorIconKey =
  | 'bank'
  | 'card'
  | 'ewallet'
  | 'octopus'
  | 'cash'
  | 'coins'
  | 'time_deposit'
  | 'building'
  | 'investment'
  | 'mpf'
  | 'dining'
  | 'transport'
  | 'coffee'
  | 'drinks'
  | 'groceries'
  | 'shopping'
  | 'entertainment'
  | 'subscription'
  | 'health'
  | 'housing'
  | 'utilities'
  | 'gift'
  | 'social'
  | 'travel'
  | 'education'
  | 'salary'
  | 'briefcase'
  | 'target'
  | 'shield'
  | 'book'
  | 'pet'
  | 'dog'
  | 'laptop'
  | 'receipt'
  | 'tag'
  | 'zap'
  | 'pin'
  | 'question'
  | 'transfer'
  | 'refund'
  | 'calendar'
  | 'clock'
  | 'gem'
  | 'leaf'
  | 'flame'
  | 'piggy'
  | 'award'
  | 'puzzle'
  | 'couple'
  | 'heart'
  | 'music'
  | 'game'
  | 'car'
  | 'home'
  | 'scissors'
  | 'alert'
  | 'check'
  | 'check_circle'
  | 'lock'
  | 'search'
  | 'sparkles'
  | 'folder'
  | 'layers'
  | 'file'
  | 'message'
  | 'phone'
  | 'wrench'
  | 'compass'
  | 'mic'
  | 'plus'
  | 'paperclip'
  | 'star'
  | 'dot'
  | 'repeat';

export interface VectorIconOption {
  key: VectorIconKey;
  label: string;
}

const ICON_COMPONENTS: Record<VectorIconKey, LucideIcon> = {
  bank: Landmark,
  card: CreditCard,
  ewallet: Smartphone,
  octopus: CircleDot,
  cash: Banknote,
  coins: Coins,
  time_deposit: Building2,
  building: Building2,
  investment: TrendingUp,
  mpf: Shield,
  dining: Utensils,
  transport: TrainFront,
  coffee: Coffee,
  drinks: Coffee,
  groceries: ShoppingCart,
  shopping: ShoppingBag,
  entertainment: Film,
  subscription: Tv,
  health: HeartPulse,
  housing: Home,
  utilities: Lightbulb,
  gift: Gift,
  social: Users,
  travel: Plane,
  education: GraduationCap,
  salary: Banknote,
  briefcase: Briefcase,
  target: Target,
  shield: Shield,
  book: BookOpen,
  pet: Cat,
  dog: Dog,
  laptop: Laptop,
  receipt: Receipt,
  tag: Tag,
  zap: Zap,
  pin: Pin,
  question: HelpCircle,
  transfer: Scale,
  refund: RotateCcw,
  calendar: CalendarClock,
  clock: Clock,
  gem: Gem,
  leaf: Leaf,
  flame: Flame,
  piggy: PiggyBank,
  award: Award,
  puzzle: Puzzle,
  couple: Users,
  heart: Heart,
  music: Music,
  game: Gamepad2,
  car: Car,
  home: Home,
  scissors: Scissors,
  alert: AlertTriangle,
  check: Check,
  check_circle: CheckCircle2,
  lock: Lock,
  search: Search,
  sparkles: Sparkles,
  folder: Folder,
  layers: Layers,
  file: FileText,
  message: MessageSquare,
  phone: Phone,
  wrench: Wrench,
  compass: Compass,
  mic: Mic,
  plus: Plus,
  paperclip: Paperclip,
  star: Star,
  dot: CircleDot,
  repeat: Repeat,
};

/**
 * Legacy emoji → semantic vector icon lookup table.
 * Keeps existing IndexedDB vaults and shared starter definitions 100% compatible
 * while guaranteeing zero emojis ever render in the UI.
 */
const LEGACY_EMOJI_TO_KEY: Record<string, VectorIconKey> = {
  '🏦': 'bank',
  '💳': 'card',
  '📱': 'ewallet',
  '💙': 'ewallet',
  '💚': 'ewallet',
  '🐙': 'octopus',
  '💵': 'cash',
  '🏛️': 'time_deposit',
  '🏛': 'time_deposit',
  '📈': 'investment',
  '🛡️': 'shield',
  '🛡': 'shield',
  '💰': 'coins',
  '💎': 'gem',
  '🍜': 'dining',
  '🚇': 'transport',
  '🧋': 'drinks',
  '☕': 'coffee',
  '🍻': 'social',
  '🧻': 'groceries',
  '💡': 'utilities',
  '🏠': 'home',
  '🛒': 'groceries',
  '🎬': 'entertainment',
  '🛍️': 'shopping',
  '🛍': 'shopping',
  '💊': 'health',
  '💝': 'heart',
  '❓': 'question',
  '📌': 'pin',
  '⚡': 'zap',
  '📘': 'book',
  '📒': 'book',
  '✈️': 'travel',
  '✈': 'travel',
  '💼': 'briefcase',
  '🎉': 'award',
  '🐱': 'pet',
  '🐶': 'dog',
  '🎓': 'education',
  '🎯': 'target',
  '🧾': 'receipt',
  '🏥': 'health',
  '🎁': 'gift',
  '💻': 'laptop',
  '⚖️': 'transfer',
  '⚖': 'transfer',
  '✂️': 'scissors',
  '✂': 'scissors',
  '↩️': 'refund',
  '↩': 'refund',
  '⏳': 'clock',
  '🔥': 'flame',
  '🐷': 'piggy',
  '🏷️': 'tag',
  '🏷': 'tag',
  '🌿': 'leaf',
  '🌱': 'leaf',
  '🧩': 'puzzle',
  '💑': 'couple',
  '⚠️': 'alert',
  '⚠': 'alert',
  '✅': 'check_circle',
  '🔒': 'lock',
  '🔍': 'search',
  '🔎': 'search',
  '✨': 'sparkles',
  '➕': 'plus',
  '🎙️': 'mic',
  '🎙': 'mic',
  '📊': 'layers',
  '🩺': 'health',
  '👉': 'compass',
  '👏': 'award',
  '💬': 'message',
  '📄': 'file',
  '🔗': 'repeat',
  '🔄': 'repeat',
  '👤': 'social',
  '✏️': 'wrench',
  '✏': 'wrench',
  '🟢': 'dot',
  '🟡': 'dot',
  '🟠': 'dot',
  '📎': 'paperclip',
  '★': 'star',
  '✓': 'check',
  '➜': 'compass',
};

const ALIAS_KEYS: Record<string, VectorIconKey> = {
  wallet: 'cash',
  bank_account: 'bank',
  credit_card: 'card',
  chart: 'layers',
  food: 'dining',
  general: 'tag',
  fund: 'target',
  ledger: 'book',
  medical: 'health',
};

export function resolveVectorIconKey(raw?: string | null): VectorIconKey {
  const value = raw?.trim();
  if (!value) return 'tag';
  if (value in ICON_COMPONENTS) return value as VectorIconKey;
  if (value in ALIAS_KEYS) return ALIAS_KEYS[value]!;
  if (value in LEGACY_EMOJI_TO_KEY) return LEGACY_EMOJI_TO_KEY[value]!;
  const stripped = value.replace(/\uFE0F/g, '');
  if (stripped in LEGACY_EMOJI_TO_KEY) return LEGACY_EMOJI_TO_KEY[stripped]!;
  return 'tag';
}

export function stripUiEmojis(text: string): string {
  return text
    .replace(/[\p{Extended_Pictographic}\u2600-\u27BF\uFE0F\u200D]/gu, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export interface EntityIconProps {
  icon?: string | null;
  size?: number;
  className?: string;
  style?: CSSProperties;
  strokeWidth?: number;
}

export function EntityIcon({
  icon,
  size = 16,
  className = '',
  style,
  strokeWidth = 1.85,
}: EntityIconProps) {
  const key = resolveVectorIconKey(icon);
  const Icon = ICON_COMPONENTS[key];
  return (
    <Icon
      size={size}
      strokeWidth={strokeWidth}
      className={`shrink-0 ${className}`}
      style={style}
      aria-hidden="true"
    />
  );
}

export type IconBadgeTone = 'accent' | 'green' | 'orange' | 'red' | 'indigo' | 'neutral';

const TONE_CLASSES: Record<IconBadgeTone, string> = {
  accent: 'lf-icon-squircle',
  green: 'bg-[#34C759]/12 text-[#248A3D] dark:bg-[#30D158]/20 dark:text-[#30D158]',
  orange: 'bg-[#FF9500]/12 text-[#C93400] dark:bg-[#FF9F0A]/20 dark:text-[#FF9F0A]',
  red: 'bg-[#FF3B30]/12 text-[#D70015] dark:bg-[#FF453A]/20 dark:text-[#FF453A]',
  indigo: 'bg-[#5856D6]/12 text-[#5856D6] dark:bg-[#5E5CE6]/22 dark:text-[#A5A4FF]',
  neutral: 'bg-[#767680]/12 text-[#1D1D1F] dark:bg-[#767680]/26 dark:text-white',
};

const BADGE_SIZES: Record<'xs' | 'sm' | 'md' | 'lg', { box: string; icon: number }> = {
  xs: { box: 'h-6 w-6 rounded-[8px]', icon: 13 },
  sm: { box: 'h-8 w-8 rounded-[10px]', icon: 15 },
  md: { box: 'h-9 w-9 rounded-[12px]', icon: 17 },
  lg: { box: 'h-11 w-11 rounded-[14px]', icon: 20 },
};

export interface IconBadgeProps {
  icon?: string | null;
  tone?: IconBadgeTone;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  className?: string;
}

export function IconBadge({
  icon,
  tone = 'accent',
  size = 'md',
  className = '',
}: IconBadgeProps) {
  const s = BADGE_SIZES[size];
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center ${s.box} ${TONE_CLASSES[tone]} ${className}`}
    >
      <EntityIcon icon={icon} size={s.icon} />
    </span>
  );
}

export const ACCOUNT_ICON_OPTIONS: VectorIconOption[] = [
  { key: 'bank', label: '銀行' },
  { key: 'card', label: '信用卡' },
  { key: 'ewallet', label: '錢包' },
  { key: 'octopus', label: '八達通' },
  { key: 'cash', label: '現金' },
  { key: 'time_deposit', label: '定期' },
  { key: 'investment', label: '投資' },
  { key: 'shield', label: '強積金' },
  { key: 'coins', label: '儲蓄' },
  { key: 'gem', label: '資產' },
  { key: 'building', label: '物業' },
  { key: 'briefcase', label: '商務' },
];

export const CATEGORY_ICON_OPTIONS: VectorIconOption[] = [
  { key: 'dining', label: '餐飲' },
  { key: 'transport', label: '交通' },
  { key: 'coffee', label: '咖啡' },
  { key: 'groceries', label: '超市' },
  { key: 'shopping', label: '購物' },
  { key: 'subscription', label: '訂閱' },
  { key: 'entertainment', label: '娛樂' },
  { key: 'health', label: '醫療' },
  { key: 'housing', label: '住屋' },
  { key: 'utilities', label: '水電' },
  { key: 'social', label: '社交' },
  { key: 'gift', label: '禮物' },
  { key: 'heart', label: '家人' },
  { key: 'travel', label: '旅遊' },
  { key: 'education', label: '進修' },
  { key: 'pet', label: '寵物' },
  { key: 'car', label: '座駕' },
  { key: 'phone', label: '通訊' },
  { key: 'music', label: '音樂' },
  { key: 'game', label: '遊戲' },
  { key: 'wrench', label: '維修' },
  { key: 'tag', label: '其他' },
];

export const FUND_ICON_OPTIONS: VectorIconOption[] = [
  { key: 'target', label: '目標' },
  { key: 'travel', label: '旅遊' },
  { key: 'shield', label: '備用' },
  { key: 'receipt', label: '交稅' },
  { key: 'health', label: '醫療' },
  { key: 'gift', label: '禮物' },
  { key: 'laptop', label: '數碼' },
  { key: 'housing', label: '家居' },
  { key: 'car', label: '買車' },
  { key: 'education', label: '學費' },
  { key: 'gem', label: '婚禮' },
  { key: 'piggy', label: '儲錢' },
];

export const LEDGER_ICON_OPTIONS: VectorIconOption[] = [
  { key: 'book', label: '日常' },
  { key: 'travel', label: '旅遊' },
  { key: 'home', label: '家庭' },
  { key: 'briefcase', label: '工作' },
  { key: 'award', label: '活動' },
  { key: 'pet', label: '寵物' },
  { key: 'education', label: '進修' },
  { key: 'card', label: '卡帳' },
  { key: 'shield', label: '保險' },
  { key: 'target', label: '專項' },
];

export const TEMPLATE_ICON_OPTIONS: VectorIconOption[] = [
  { key: 'zap', label: '快捷' },
  { key: 'coffee', label: '早餐' },
  { key: 'dining', label: '餐飲' },
  { key: 'transport', label: '交通' },
  { key: 'groceries', label: '超市' },
  { key: 'shopping', label: '購物' },
  { key: 'subscription', label: '訂閱' },
  { key: 'utilities', label: '繳費' },
];

export interface VectorIconPickerProps {
  value: string;
  options: VectorIconOption[];
  onChange: (nextKey: VectorIconKey) => void;
  columns?: 4 | 5 | 6;
  compact?: boolean;
}

export function VectorIconPicker({
  value,
  options,
  onChange,
  columns = 4,
  compact = false,
}: VectorIconPickerProps) {
  const activeKey = resolveVectorIconKey(value);
  const gridCols =
    columns === 6 ? 'grid-cols-6' : columns === 5 ? 'grid-cols-5' : 'grid-cols-4';
  return (
    <div className={`grid ${gridCols} gap-1.5`} role="radiogroup" aria-label="選擇圖示">
      {options.map((opt) => {
        const selected = activeKey === opt.key;
        return (
          <button
            key={opt.key}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={opt.label}
            onClick={() => onChange(opt.key)}
            className={`flex flex-col items-center justify-center gap-1 rounded-[12px] border transition active:scale-95 ${
              compact ? 'py-1.5' : 'py-2'
            } ${
              selected
                ? 'lf-accent-bg border-transparent shadow-xs'
                : 'border-black/[0.06] bg-[#F2F2F7]/80 text-[#1D1D1F] dark:border-white/[0.08] dark:bg-[#2C2C2E] dark:text-white'
            }`}
          >
            <EntityIcon icon={opt.key} size={compact ? 14 : 16} />
            <span
              className={`text-[10px] leading-none font-medium ${
                selected ? 'text-white' : 'text-[#6E6E73] dark:text-[#AEAEB2]'
              }`}
            >
              {opt.label}
            </span>
          </button>
        );
      })}
    </div>
  );
}
