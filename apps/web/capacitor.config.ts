import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'hk.ledgerflow.app',
  appName: '智帳通',
  webDir: 'dist',
  server: {
    iosScheme: 'capacitor',
    androidScheme: 'https',
    allowNavigation: ['ledgerflow-hk.pages.dev', 'accounts.google.com', 'www.googleapis.com'],
  },
  ios: {
    contentInset: 'automatic',
    allowsLinkPreview: false,
    scrollEnabled: true,
    preferredContentMode: 'mobile',
  },
  plugins: {
    LocalNotifications: {
      smallIcon: 'ic_stat_icon_config_sample',
      iconColor: '#007AFF',
    },
    StatusBar: {
      overlaysWebView: false,
    },
  },
};

export default config;
