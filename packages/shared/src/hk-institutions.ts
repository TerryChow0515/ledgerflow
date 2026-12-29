import type { AccountDto, AccountKind, AccountSubType } from './types.js';

export type HkInstitutionGroup =
  | 'ewallet'
  | 'digital_bank'
  | 'retail_bank'
  | 'credit_card'
  | 'broker'
  | 'fps';

export const HK_INSTITUTION_GROUP_LABELS: Record<HkInstitutionGroup, string> = {
  ewallet: '香港電子支付／儲值工具',
  digital_bank: '香港數字銀行（全部 8 間）',
  retail_bank: '香港傳統零售銀行（20 間）',
  credit_card: '香港熱門信用卡／發卡機構',
  broker: '券商／投資／強積金',
  fps: '通用轉數快通道',
};

export interface HkInstitutionRule {
  /** 穩定機構代碼（改名永不改變） */
  key: string;
  /** 信用卡所屬母銀行 key（例如 hsbc_red -> hsbc） */
  parentKey?: string;
  /** 顯示與月結單提示標籤 */
  label: string;
  /** 簡稱（供截圖子戶口繼承前綴） */
  shortBrand?: string;
  group: HkInstitutionGroup;
  defaultKind: 'asset' | 'liability';
  defaultSubType: Exclude<AccountSubType, 'adjustment'>;
  icon: string;
  statementKind: 'wallet' | 'bank' | 'fps';
  /** 辨識截圖／月結單／電郵標頭 */
  matchPattern: RegExp;
  /** 兼容未設定 institutionKey 的舊帳戶名稱 */
  accountTokens: string[];
  /** 若為 true，截圖辨識僅於標題出現明確戶口語境時匹配，避免錢包首頁圖示捷徑誤觸發 */
  screenshotOnlyWhenExplicit?: boolean;
}

/**
 * 全香港銀行、數字銀行、電子支付、熱門信用卡與券商單一真理來源規則庫。
 * 順序重要：信用卡產品／電子錢包優先於泛用銀行母品牌。
 */
export const HK_INSTITUTIONS: HkInstitutionRule[] = [
  // --- 1. 香港電子支付 / 持牌 SVF (ewallet) ---
  {
    key: 'payme',
    label: 'PayMe',
    group: 'ewallet',
    defaultKind: 'asset',
    defaultSubType: 'ewallet',
    icon: '📱',
    statementKind: 'wallet',
    matchPattern: /\bpayme\b/i,
    accountTokens: ['payme'],
  },
  {
    key: 'alipayhk',
    label: 'AlipayHK',
    group: 'ewallet',
    defaultKind: 'asset',
    defaultSubType: 'ewallet',
    icon: '💙',
    statementKind: 'wallet',
    matchPattern: /\balipay(?:\s*hk)?\b|支付寶/i,
    accountTokens: ['alipay', '支付寶'],
  },
  {
    key: 'wechat_pay_hk',
    label: 'WeChat Pay HK',
    group: 'ewallet',
    defaultKind: 'asset',
    defaultSubType: 'ewallet',
    icon: '💚',
    statementKind: 'wallet',
    matchPattern: /wechat\s*pay(?:\s*hk)?|微信支付/i,
    accountTokens: ['wechat', '微信'],
  },
  {
    key: 'octopus',
    label: '八達通',
    group: 'ewallet',
    defaultKind: 'asset',
    defaultSubType: 'octopus',
    icon: '🐙',
    statementKind: 'wallet',
    matchPattern: /\boctopus\b|八達通/i,
    accountTokens: ['八達通', 'octopus'],
  },
  {
    key: 'tap_and_go',
    label: 'Tap & Go 拍住賞',
    group: 'ewallet',
    defaultKind: 'asset',
    defaultSubType: 'ewallet',
    icon: '💳',
    statementKind: 'wallet',
    matchPattern: /tap\s*(?:&|and)\s*go|拍住賞/i,
    accountTokens: ['tap & go', 'tap and go', 'tap&go', '拍住賞'],
  },
  {
    key: 'boc_pay',
    label: 'BoC Pay',
    parentKey: 'bochk',
    group: 'ewallet',
    defaultKind: 'asset',
    defaultSubType: 'ewallet',
    icon: '📱',
    statementKind: 'wallet',
    matchPattern: /\bboc\s*pay\b/i,
    accountTokens: ['boc pay', 'bocpay'],
  },
  {
    key: 'tng',
    label: 'TNG 錢包',
    group: 'ewallet',
    defaultKind: 'asset',
    defaultSubType: 'ewallet',
    icon: '📱',
    statementKind: 'wallet',
    matchPattern: /\btng\b(?:\s*wallet|\s*錢包)?/i,
    accountTokens: ['tng'],
  },
  {
    key: 'unionpay_app',
    label: '雲閃付 UnionPay',
    group: 'ewallet',
    defaultKind: 'asset',
    defaultSubType: 'ewallet',
    icon: '📱',
    statementKind: 'wallet',
    matchPattern: /雲閃付|unionpay\s*app/i,
    accountTokens: ['雲閃付', 'unionpay app'],
  },

  // --- 2. 香港熱門信用卡產品（優先於母銀行品牌） ---
  {
    key: 'boc_chill',
    parentKey: 'bochk',
    label: '中銀 Chill Platinum',
    shortBrand: '中銀',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /中銀\s*chill(?:\s*platinum)?|boc\s*chill/i,
    accountTokens: ['chill', '中銀 chill', 'boc chill'],
  },
  {
    key: 'boc_cheers',
    parentKey: 'bochk',
    label: '中銀 Cheers Visa',
    shortBrand: '中銀',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /中銀\s*cheers|boc\s*cheers/i,
    accountTokens: ['cheers', '中銀 cheers'],
  },
  {
    key: 'hsbc_red',
    parentKey: 'hsbc',
    label: 'HSBC Red 信用卡',
    shortBrand: 'HSBC',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /hsbc\s*red(?:\s*card)?|滙豐\s*red|匯豐\s*red/i,
    accountTokens: ['hsbc red', 'red card', 'red 信用卡'],
  },
  {
    key: 'hsbc_everymile',
    parentKey: 'hsbc',
    label: 'HSBC EveryMile',
    shortBrand: 'HSBC',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /hsbc\s*everymile|everymile/i,
    accountTokens: ['everymile'],
  },
  {
    key: 'hsbc_vs',
    parentKey: 'hsbc',
    label: 'HSBC Visa Signature',
    shortBrand: 'HSBC',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /hsbc\s*visa\s*signature|\bvisa\s*signature\b/i,
    accountTokens: ['visa signature', 'hsbc vs'],
  },
  {
    key: 'hsbc_pulse',
    parentKey: 'hsbc',
    label: 'HSBC Pulse 銀聯',
    shortBrand: 'HSBC',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /hsbc\s*pulse|pulse\s*銀聯|pulse\s*unionpay/i,
    accountTokens: ['hsbc pulse', 'pulse'],
  },
  {
    key: 'hang_seng_mmpower',
    parentKey: 'hang_seng',
    label: '恒生 MMPOWER',
    shortBrand: '恒生',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /mmpower|恒生\s*mmpower|恆生\s*mmpower/i,
    accountTokens: ['mmpower'],
  },
  {
    key: 'hang_seng_enjoy',
    parentKey: 'hang_seng',
    label: '恒生 enJoy 卡',
    shortBrand: '恒生',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /hang\s*seng\s*enjoy|恒生\s*enjoy|恆生\s*enjoy|\benjoy\s*(?:card|卡|visa)\b/i,
    accountTokens: ['enjoy 卡', 'enjoy card'],
  },
  {
    key: 'hang_seng_travel_plus',
    parentKey: 'hang_seng',
    label: '恒生 Travel+',
    shortBrand: '恒生',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /hang\s*seng\s*travel\+|恒生\s*travel\+|恆生\s*travel\+/i,
    accountTokens: ['travel+'],
  },
  {
    key: 'mox_credit',
    parentKey: 'mox',
    label: 'Mox Credit',
    shortBrand: 'Mox',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /mox\s*credit/i,
    accountTokens: ['mox credit'],
  },
  {
    key: 'za_card',
    parentKey: 'za_bank',
    label: 'ZA Card',
    shortBrand: 'ZA',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /za\s*card/i,
    accountTokens: ['za card'],
  },
  {
    key: 'citi_cash_back',
    parentKey: 'citi_hk',
    label: 'Citi Cash Back',
    shortBrand: 'Citi',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /citi\s*cash\s*back/i,
    accountTokens: ['citi cash back'],
  },
  {
    key: 'citi_rewards',
    parentKey: 'citi_hk',
    label: 'Citi Rewards',
    shortBrand: 'Citi',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /citi\s*rewards/i,
    accountTokens: ['citi rewards'],
  },
  {
    key: 'sc_simply_cash',
    parentKey: 'sc_hk',
    label: '渣打 Simply Cash',
    shortBrand: '渣打',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /simply\s*cash|渣打\s*simply\s*cash/i,
    accountTokens: ['simply cash'],
  },
  {
    key: 'sc_cathay',
    parentKey: 'sc_hk',
    label: '渣打國泰 Mastercard',
    shortBrand: '渣打',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /渣打國泰|standard\s*chartered\s*cathay|sc\s*cathay/i,
    accountTokens: ['渣打國泰', 'cathay mastercard', '國泰'],
  },
  {
    key: 'sc_smart',
    parentKey: 'sc_hk',
    label: '渣打 Smart Card',
    shortBrand: '渣打',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /渣打\s*smart|sc\s*smart\s*card|\bsmart\s*card\b/i,
    accountTokens: ['smart card', '渣打 smart'],
  },
  {
    key: 'dbs_live_fresh',
    parentKey: 'dbs_hk',
    label: 'DBS Live Fresh',
    shortBrand: 'DBS',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /dbs\s*live\s*fresh|live\s*fresh/i,
    accountTokens: ['live fresh'],
  },
  {
    key: 'dbs_black',
    parentKey: 'dbs_hk',
    label: 'DBS Black World',
    shortBrand: 'DBS',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /dbs\s*black(?:\s*world)?/i,
    accountTokens: ['dbs black'],
  },
  {
    key: 'dbs_compass',
    parentKey: 'dbs_hk',
    label: 'DBS Compass Visa',
    shortBrand: 'DBS',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /dbs\s*compass|compass\s*visa/i,
    accountTokens: ['compass'],
  },
  {
    key: 'dbs_eminent',
    parentKey: 'dbs_hk',
    label: 'DBS Eminent',
    shortBrand: 'DBS',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /dbs\s*eminent/i,
    accountTokens: ['dbs eminent', 'eminent'],
  },
  {
    key: 'bea_world',
    parentKey: 'bea',
    label: '東亞 BEA World',
    shortBrand: '東亞',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /bea\s*world|東亞\s*world|bea\s*i-?titanium/i,
    accountTokens: ['bea world', 'i-titanium'],
  },
  {
    key: 'dah_sing_one',
    parentKey: 'dah_sing',
    label: '大新 ONE+',
    shortBrand: '大新',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /大新\s*one\+|dah\s*sing\s*one\+/i,
    accountTokens: ['one+'],
  },
  {
    key: 'wewa',
    label: 'WeWa 信用卡',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /\bwewa\b/i,
    accountTokens: ['wewa'],
  },
  {
    key: 'earnmore',
    label: 'EarnMORE 信用卡',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /\bearnmore\b/i,
    accountTokens: ['earnmore'],
  },
  {
    key: 'aeon_hk',
    label: 'AEON 信用卡',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /\baeon\b.*(?:card|信用卡|visa|master)/i,
    accountTokens: ['aeon'],
  },
  {
    key: 'sim_card',
    label: 'sim Credit Card',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /\bsim\s*credit\s*card\b|\bsim\s*world\s*mastercard\b/i,
    accountTokens: ['sim credit', 'sim card'],
  },
  {
    key: 'amex_hk',
    label: 'American Express',
    group: 'credit_card',
    defaultKind: 'liability',
    defaultSubType: 'credit_card',
    icon: '💳',
    statementKind: 'bank',
    matchPattern: /american\s*express|\bamex\b|美國運通/i,
    accountTokens: ['amex', 'american express', '美國運通'],
  },

  // --- 3. 券商 / 投資 / 強積金 (broker) ---
  {
    key: 'mpf',
    label: '強積金 MPF',
    group: 'broker',
    defaultKind: 'asset',
    defaultSubType: 'mpf',
    icon: '🛡️',
    statementKind: 'bank',
    matchPattern: /強積金|\bmpf\b/i,
    accountTokens: ['mpf', '強積金'],
  },
  {
    key: 'futu',
    label: '富途牛牛',
    group: 'broker',
    defaultKind: 'asset',
    defaultSubType: 'investment',
    icon: '📈',
    statementKind: 'bank',
    matchPattern: /富途|futu|moomoo/i,
    accountTokens: ['富途', 'futu', 'moomoo'],
  },
  {
    key: 'ibkr',
    label: 'IBKR 投資戶口',
    group: 'broker',
    defaultKind: 'asset',
    defaultSubType: 'investment',
    icon: '📈',
    statementKind: 'bank',
    matchPattern: /\bibkr\b|interactive\s*brokers/i,
    accountTokens: ['ibkr', 'interactive brokers'],
  },
  {
    key: 'longbridge',
    label: '長橋證券',
    group: 'broker',
    defaultKind: 'asset',
    defaultSubType: 'investment',
    icon: '📈',
    statementKind: 'bank',
    matchPattern: /長橋|longbridge/i,
    accountTokens: ['長橋', 'longbridge'],
  },
  {
    key: 'tiger_brokers',
    label: '老虎證券',
    group: 'broker',
    defaultKind: 'asset',
    defaultSubType: 'investment',
    icon: '📈',
    statementKind: 'bank',
    matchPattern: /老虎證券|tiger\s*brokers/i,
    accountTokens: ['老虎', 'tiger brokers'],
  },
  {
    key: 'webull_hk',
    label: '微牛 Webull',
    group: 'broker',
    defaultKind: 'asset',
    defaultSubType: 'investment',
    icon: '📈',
    statementKind: 'bank',
    matchPattern: /微牛|webull/i,
    accountTokens: ['微牛', 'webull'],
  },

  // --- 4. 香港傳統零售銀行 (20 間) ---
  {
    key: 'hsbc',
    label: 'HSBC 滙豐',
    shortBrand: 'HSBC',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bhsbc\b|滙豐|匯豐/i,
    accountTokens: ['hsbc', '滙豐', '匯豐', 'red', 'everymile'],
  },
  {
    key: 'hang_seng',
    label: '恒生銀行',
    shortBrand: '恒生',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /hang\s*seng|恒生|恆生/i,
    accountTokens: ['恒生', '恆生', 'hang seng', 'mmpower'],
  },
  {
    key: 'bochk',
    label: '中銀香港 BOC',
    shortBrand: '中銀',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bbochk\b|\bboc\b|bank\s+of\s+china|中銀/i,
    accountTokens: ['boc', 'bochk', '中銀', 'cheers', 'chill'],
  },
  {
    key: 'sc_hk',
    label: '渣打銀行',
    shortBrand: '渣打',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /standard\s*chartered|\bsc\b\s*(?:bank|card|hk|simply|cathay)|渣打/i,
    accountTokens: ['渣打', 'standard chartered', 'sc', 'smart', 'cathay', '國泰'],
  },
  {
    key: 'bea',
    label: '東亞銀行 BEA',
    shortBrand: '東亞',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bbea\b|bank\s+of\s+east\s+asia|東亞/i,
    accountTokens: ['bea', '東亞', 'supremegold'],
  },
  {
    key: 'dbs_hk',
    label: 'DBS 星展',
    shortBrand: 'DBS',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bdbs\b|星展/i,
    accountTokens: ['dbs', '星展', 'live fresh', 'compass'],
  },
  {
    key: 'citi_hk',
    label: 'Citi 花旗',
    shortBrand: 'Citi',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bciti(?:bank)?\b|花旗/i,
    accountTokens: ['citi', '花旗'],
  },
  {
    key: 'icbc_asia',
    label: '工銀亞洲 ICBC',
    shortBrand: '工銀',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bicbc\s*(?:\(asia\)|asia)?\b|工銀亞洲|工商銀行/i,
    accountTokens: ['icbc', '工銀', '工商銀行'],
  },
  {
    key: 'ccb_asia',
    label: '建行亞洲 CCB',
    shortBrand: '建行',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bccb\s*(?:\(asia\)|asia)?\b|china\s*construction\s*bank|建行亞洲|建設銀行/i,
    accountTokens: ['ccb', '建行', '建設銀行'],
  },
  {
    key: 'cncbi',
    label: '信銀國際 CNCBI',
    shortBrand: '信銀',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bcncbi\b|citic\s*bank\s*international|inmotion|信銀國際|中信銀行\(國際\)/i,
    accountTokens: ['cncbi', '信銀', 'inmotion', '中信銀行'],
  },
  {
    key: 'cmb_wing_lung',
    label: '招商永隆銀行',
    shortBrand: '招商永隆',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /cmb\s*wing\s*lung|wing\s*lung\s*bank|招商永隆|永隆銀行/i,
    accountTokens: ['cmb wing lung', 'wing lung', '招商永隆', '永隆'],
  },
  {
    key: 'dah_sing',
    label: '大新銀行 Dah Sing',
    shortBrand: '大新',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /dah\s*sing|大新銀行|大新/i,
    accountTokens: ['dah sing', '大新'],
  },
  {
    key: 'ocbc_hk',
    label: '華僑銀行 OCBC',
    shortBrand: 'OCBC',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bocbc\b|wing\s*hang|華僑銀行|華僑永亨/i,
    accountTokens: ['ocbc', '華僑', '永亨'],
  },
  {
    key: 'chong_hing',
    label: '創興銀行 Chong Hing',
    shortBrand: '創興',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /chong\s*hing|創興銀行|創興/i,
    accountTokens: ['chong hing', '創興'],
  },
  {
    key: 'shacom',
    label: '上海商業銀行 Shacom',
    shortBrand: '上商',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /shanghai\s*commercial|\bshacom\b|上海商業銀行|上商/i,
    accountTokens: ['shacom', '上海商業', '上商'],
  },
  {
    key: 'fubon_hk',
    label: '富邦銀行 Fubon',
    shortBrand: '富邦',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bfubon\b|富邦銀行|富邦/i,
    accountTokens: ['fubon', '富邦'],
  },
  {
    key: 'ncb_hk',
    label: '南洋商業銀行 NCB',
    shortBrand: '南商',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /nanyang\s*commercial|\bncb\b|南洋商業銀行|南商/i,
    accountTokens: ['ncb', '南洋商業', '南商'],
  },
  {
    key: 'public_bank_hk',
    label: '大眾銀行 Public Bank',
    shortBrand: '大眾',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /public\s*bank|大眾銀行/i,
    accountTokens: ['public bank', '大眾銀行'],
  },
  {
    key: 'bocom_hk',
    label: '交通銀行香港 BoCom',
    shortBrand: '交銀',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /bank\s+of\s+communications|\bbocom\b|交通銀行|交銀/i,
    accountTokens: ['bocom', '交通銀行', '交銀'],
  },
  {
    key: 'chiyu',
    label: '集友銀行 Chiyu',
    shortBrand: '集友',
    group: 'retail_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /chiyu\s*bank|集友銀行|集友/i,
    accountTokens: ['chiyu', '集友'],
  },

  // --- 5. 全港 8 間數字銀行 (digital_bank) ---
  {
    key: 'mox',
    label: 'Mox Bank',
    shortBrand: 'Mox',
    group: 'digital_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bmox\b/i,
    accountTokens: ['mox'],
  },
  {
    key: 'za_bank',
    label: 'ZA Bank',
    shortBrand: 'ZA',
    group: 'digital_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bza\s*bank\b|\bza\s*card\b|眾安/i,
    accountTokens: ['za', '眾安'],
  },
  {
    key: 'livi',
    label: 'Livi Bank',
    shortBrand: 'Livi',
    group: 'digital_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\blivi(?:\s*bank)?\b/i,
    accountTokens: ['livi'],
  },
  {
    key: 'welab',
    label: 'WeLab Bank',
    shortBrand: 'WeLab',
    group: 'digital_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bwelab(?:\s*bank)?\b|匯立/i,
    accountTokens: ['welab', '匯立'],
  },
  {
    key: 'airstar',
    label: 'Airstar 天星',
    shortBrand: 'Airstar',
    group: 'digital_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bairstar\b|天星/i,
    accountTokens: ['airstar', '天星'],
  },
  {
    key: 'paobank',
    label: 'PAObank',
    shortBrand: 'PAObank',
    group: 'digital_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /\bpaobank\b|\bpao\s*bank\b|平安壹賬通/i,
    accountTokens: ['paobank', 'pao'],
  },
  {
    key: 'fusion_bank',
    label: '富融銀行 Fusion',
    shortBrand: '富融',
    group: 'digital_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /fusion\s*bank|富融銀行|富融/i,
    accountTokens: ['fusion', '富融'],
  },
  {
    key: 'ant_bank',
    label: '螞蟻銀行 Ant Bank',
    shortBrand: '螞蟻銀行',
    group: 'digital_bank',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '🏦',
    statementKind: 'bank',
    matchPattern: /ant\s*bank|螞蟻銀行/i,
    accountTokens: ['ant bank', '螞蟻銀行'],
    screenshotOnlyWhenExplicit: true,
  },

  // --- 6. 通用 FPS 轉數快通道 ---
  {
    key: 'fps',
    label: 'FPS 轉數快',
    group: 'fps',
    defaultKind: 'asset',
    defaultSubType: 'bank',
    icon: '⚡',
    statementKind: 'fps',
    matchPattern: /\bfps\b\s*(?:payment|faster|transfer|edda|advice)|faster\s+payment\s+system|轉數快/i,
    accountTokens: ['fps', '轉數快'],
  },
];

const BY_KEY = new Map<string, HkInstitutionRule>(HK_INSTITUTIONS.map((r) => [r.key, r]));
const BY_LABEL = new Map<string, HkInstitutionRule>(
  HK_INSTITUTIONS.map((r) => [r.label.toLowerCase(), r]),
);

export function getHkInstitutionByKey(key: string | null | undefined): HkInstitutionRule | null {
  if (!key) return null;
  return BY_KEY.get(key.trim().toLowerCase()) ?? null;
}

export function findHkInstitutionByLabel(
  label: string | null | undefined,
): HkInstitutionRule | null {
  if (!label) return null;
  const exact = BY_LABEL.get(label.trim().toLowerCase());
  if (exact) return exact;
  return (
    HK_INSTITUTIONS.find((r) => r.matchPattern.test(label)) ?? null
  );
}

/**
 * 從帳戶名稱或標頭文字推斷最精確的香港機構 key。
 * 傳入 kind / subType 可避免「HSBC」資產戶口被誤判為信用卡子產品。
 */
export function inferInstitutionKeyFromText(
  text: string | null | undefined,
  hint?: { kind?: AccountKind; subType?: AccountSubType },
): string | null {
  const s = (text ?? '').trim();
  if (!s) return null;

  const isCard = hint?.kind === 'liability' || hint?.subType === 'credit_card';
  const searchOrder = isCard
    ? [
        ...HK_INSTITUTIONS.filter((r) => r.group === 'credit_card'),
        ...HK_INSTITUTIONS.filter(
          (r) => r.group === 'retail_bank' || r.group === 'digital_bank',
        ),
        ...HK_INSTITUTIONS.filter((r) => r.group === 'ewallet'),
      ]
    : [
        ...HK_INSTITUTIONS.filter((r) => r.group === 'ewallet'),
        ...HK_INSTITUTIONS.filter((r) => r.group === 'broker'),
        ...HK_INSTITUTIONS.filter(
          (r) => r.group === 'retail_bank' || r.group === 'digital_bank',
        ),
        ...HK_INSTITUTIONS.filter((r) => r.group === 'credit_card'),
      ];

  for (const rule of searchOrder) {
    if (rule.group === 'fps') continue;
    if (rule.matchPattern.test(s)) return rule.key;
  }
  return null;
}

/**
 * 判斷現有帳戶是否與目標機構 key 對齊（優先精確 key，其次支援信用卡/母銀行階層）。
 */
export function doesAccountMatchInstitutionKey(
  account: Pick<AccountDto, 'institutionKey' | 'kind' | 'name'>,
  targetKey: string | null | undefined,
  options?: { allowParentFallback?: boolean },
): boolean {
  if (!targetKey) return false;
  const target = getHkInstitutionByKey(targetKey);
  const accKey = account.institutionKey?.trim().toLowerCase() ?? null;
  const normalizedTarget = targetKey.trim().toLowerCase();

  if (accKey) {
    if (accKey === normalizedTarget) return true;
    if (options?.allowParentFallback && target) {
      const accRule = getHkInstitutionByKey(accKey);
      // 若月結單指向母銀行（例 hsbc），可對齊其子卡（hsbc_red，當 account 為 liability）或同母銀行戶口
      if (accRule?.parentKey === normalizedTarget) return true;
      // 若截圖指向子品牌（例 boc_pay），不隨便覆寫母銀行戶口（bochk）
    }
    return false;
  }

  return false;
}

const FINGERPRINT_OTHER_WALLET_RE =
  /alipay(?:\s*hk)?|支付寶|wechat\s*pay|微信支付|八達通|\boctopus\b|tap\s*(?:&|and)\s*go|拍住賞|\bboc\s*pay\b/i;

/**
 * 辨識香港 8 大常用銀行／電子錢包「無品牌字樣」主頁 UI 指紋（例如 PayMe、WeChat Pay HK、八達通、HSBC、中銀、恒生、ZA、Mox）。
 * 僅於 OCR 截圖標題／全文未直接出現明確 App 品牌名稱時作為後備識別，避免誤認。
 */
export function detectHkAppHomeScreenFingerprint(
  normalizedText: string,
): HkInstitutionRule | null {
  const s = normalizedText.trim();
  if (!s) return null;

  // 0. 香港金管局官方 SVF 儲值支付工具牌照號碼（100% 無歧義）
  if (/\bsvf0001\b/i.test(s)) return getHkInstitutionByKey('octopus') ?? null;
  if (/\bsvf0002\b/i.test(s)) return getHkInstitutionByKey('tap_and_go') ?? null;
  if (/\bsvf0004\b/i.test(s)) return getHkInstitutionByKey('alipayhk') ?? null;
  if (/\bsvf0005\b/i.test(s)) return getHkInstitutionByKey('wechat_pay_hk') ?? null;
  if (/\bsvf0020\b/i.test(s)) return getHkInstitutionByKey('payme') ?? null;

  const hasOtherWallet = FINGERPRINT_OTHER_WALLET_RE.test(s);

  // 1. PayMe
  if (!hasOtherWallet) {
    if (
      /港幣錢包/.test(s) &&
      /(?:策劃人生|消費賺回贈|至抵優惠|向商店付款|利是|快捷功能|總結餘)/.test(s)
    ) {
      return getHkInstitutionByKey('payme') ?? null;
    }
    let paymeHits = 0;
    for (const re of [/策劃人生/, /消費賺回贈/, /向商店付款/, /至抵優惠/, /港幣錢包/]) {
      if (re.test(s)) paymeHits += 1;
    }
    if (paymeHits >= 2) return getHkInstitutionByKey('payme') ?? null;
  }

  // 2. WeChat Pay HK
  if (!/港幣錢包/.test(s) && !/a\.?\s*point|a\+\s*rewards/i.test(s)) {
    if (/微信香港錢包|港幣零錢|零錢餘額|wep?points|內地團購外賣/i.test(s)) {
      return getHkInstitutionByKey('wechat_pay_hk') ?? null;
    }
    if (
      /支付與服務/.test(s) &&
      /wep?points|內地遊|內地團購|電訊繳費|生活繳費|生活服務|資金服務|搭車碼|滴滴出行|拼多多/i.test(s)
    ) {
      return getHkInstitutionByKey('wechat_pay_hk') ?? null;
    }
    if (
      /我的餘額/.test(s) &&
      /轉數快收款[賬帳]戶|餘額明細|身份認證/.test(s)
    ) {
      return getHkInstitutionByKey('wechat_pay_hk') ?? null;
    }
    if (/零錢|錢包/.test(s)) {
      let wxHits = 0;
      for (const re of [
        /零錢|錢包餘額/,
        /生活繳費/,
        /跨境遊|跨境支付/,
        /電子利是|利是/,
        /收付款/,
        /立減金/,
      ]) {
        if (re.test(s)) wxHits += 1;
      }
      if (wxHits >= 2) return getHkInstitutionByKey('wechat_pay_hk') ?? null;
    }
  }

  // 2.5 AlipayHK（首頁或「交易紀錄」列表截圖特徵）
  if (!/港幣錢包/.test(s) && !/支付與服務|我的餘額/.test(s)) {
    if (/a\.?\s*point|a\+\s*rewards|螞蟻銀行|ant\s*bank|alipay\s*hk\s*餘額/i.test(s)) {
      return getHkInstitutionByKey('alipayhk') ?? null;
    }
    if (/(?:來自.{1,30}的?收款|給.{1,30}的?過數)/.test(s)) {
      return getHkInstitutionByKey('alipayhk') ?? null;
    }
    if (/(?:申請匯出|收支總覽)/.test(s) && /(?:過數|淘寶|餘額|匯款|交易紀錄)/.test(s)) {
      return getHkInstitutionByKey('alipayhk') ?? null;
    }
  }

  // 3. 八達通 Octopus
  if (/好賞嘟|八達通銀包|公共交通費用補貼|自動增值服務/.test(s)) {
    return getHkInstitutionByKey('octopus') ?? null;
  }
  {
    let octHits = 0;
    for (const re of [
      /交通(?:費用)?補貼/,
      /自動增值/,
      /拍卡|查閱餘額/,
      /手機八達通|成人八達通|長者八達通|學生八達通/,
    ]) {
      if (re.test(s)) octHits += 1;
    }
    if (octHits >= 2) return getHkInstitutionByKey('octopus') ?? null;
  }

  // 4. ZA Bank
  if (/za\s*coin|錢罌|活期寶|百萬勁抽|za\s*quest|za\s*card|za\s*familiar|眾安銀行/i.test(s)) {
    return getHkInstitutionByKey('za_bank') ?? null;
  }
  {
    let zaHits = 0;
    for (const re of [/錢罌/, /活期寶/, /百萬勁抽/, /加息券/]) {
      if (re.test(s)) zaHits += 1;
    }
    if (zaHits >= 2) return getHkInstitutionByKey('za_bank') ?? null;
  }

  // 5. Mox Bank
  if (
    /flip\s*to\s*credit|mox\s*bonus|mox\s*invest/i.test(s) ||
    (/(?:目標戶口|儲蓄目標)/.test(s) && /(?:每日派息|活期年利率)/.test(s))
  ) {
    return getHkInstitutionByKey('mox') ?? null;
  }

  // 6. HSBC HK
  if (/獎賞錢|reward\s*cash|卓越理財|尚玉|綜合理財總值|分期萬應錢|萬應錢/i.test(s)) {
    return getHkInstitutionByKey('hsbc') ?? null;
  }

  // 7. 中銀香港 BOCHK
  if (/智盈理財|自在理財|中銀理財|私人財富|中銀分期易|易達錢|中銀香港/i.test(s)) {
    return getHkInstitutionByKey('bochk') ?? null;
  }
  if (
    /[賬帳]面餘額/.test(s) &&
    /可用餘額/.test(s) &&
    /(?:最近交易[紀記]錄|您沒有最近交易[紀記]錄)/.test(s) &&
    !/(?:hsbc|滙豐|匯豐|恒生|恆生|hang\s*seng|渣打|za\s*bank|mox)/i.test(s)
  ) {
    return getHkInstitutionByKey('bochk') ?? null;
  }
  if (
    /(?:資產總值|港幣等值|港元等值)/.test(s) &&
    /(?:儲蓄|往來)/.test(s) &&
    !/(?:hsbc|滙豐|匯豐|恒生|恆生|hang\s*seng|渣打|za\s*bank|mox)/i.test(s)
  ) {
    return getHkInstitutionByKey('bochk') ?? null;
  }

  // 8. 恒生銀行 Hang Seng
  if (
    /(?:\+?\s*fun\s*dollars?|優進理財|優越理財|優卓理財|簡易理財|卡數一筆清|preferred\s*banking|prestige\s*banking|signature\s*banking|simplyfund|simplystock|\bharo\b|\bhase\b|萬用錢|p\.?p\s*支付|enjoy\s*dollars?)/i.test(
      s,
    )
  ) {
    return getHkInstitutionByKey('hang_seng') ?? null;
  }
  if (
    /(?:綜合戶口|integrated\s*account)/i.test(s) &&
    !/(?:hsbc|滙豐|匯豐|中銀|bochk|渣打|za\s*bank|mox)/i.test(s)
  ) {
    let hsHits = 0;
    for (const re of [/\byuu\b/i, /轉賬及付款/, /我的戶口/, /財富管理/, /儲蓄戶口/]) {
      if (re.test(s)) hsHits += 1;
    }
    if (hsHits >= 1) return getHkInstitutionByKey('hang_seng') ?? null;
  }

  return null;
}

const HKMA_CLEARING_CODE_MAP: Record<string, string> = {
  '003': 'sc_hk',
  '004': 'hsbc',
  '006': 'citi_hk',
  '009': 'ccb_asia',
  '012': 'bochk',
  '015': 'bea',
  '016': 'dbs_hk',
  '024': 'hang_seng',
  '072': 'icbc_asia',
  '250': 'citi_hk',
  '387': 'za_bank',
  '388': 'livi',
  '389': 'mox',
  '390': 'welab',
  '391': 'fusion_bank',
  '392': 'paobank',
  '393': 'ant_bank',
  '395': 'airstar',
};

const STRUCTURED_HK_ACCOUNT_PATTERNS: RegExp[] = [
  /(?<!\d)(\d{3})[\s-]\d{3}[\s-]\d[\s-]\d{6}[\s-]\d(?!\d)/g,
  /(?<!\d)(\d{3})[\s-]\d{3}[\s-]\d{7,9}(?!\d)/g,
  /(?<!\d)(\d{3})-\d{6,9}-\d{2,3}(?!\d)/g,
  /(?<!\d)(\d{3})-\d{2,4}-\d{5,8}(?!\d)/g,
];

/**
 * 僅在記憶體中讀取香港金管局 3 位銀行結算代碼前綴以識別銀行（絕不保留或回傳完整帳號）。
 * 僅匹配結構化銀行戶口格式，絕不會誤判一般金額或日期。
 */
export function detectHkBankFromAccountClearingCode(
  rawText: string,
): HkInstitutionRule | null {
  if (!rawText) return null;
  for (const re of STRUCTURED_HK_ACCOUNT_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(rawText)) !== null) {
      const code = m[1];
      if (!code) continue;
      const bankKey = HKMA_CLEARING_CODE_MAP[code];
      if (bankKey) {
        const hit = getHkInstitutionByKey(bankKey);
        if (hit) return hit;
      }
    }
  }
  return null;
}
