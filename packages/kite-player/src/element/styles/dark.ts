/**
 * withDark 把只含 :host 规则的暗色变量展开成两份:写了 theme="dark" 时强制暗色,
 * 没写 theme="light" 时跟随系统。暗色变量因此只写一遍。
 */
export function withDark(dark: string): string {
  const on = (host: string) => dark.replace(/:host\b/g, host);
  return `${on(':host([theme="dark"])')}@media (prefers-color-scheme: dark){${on(':host(:not([theme="light"]))')}}`;
}
