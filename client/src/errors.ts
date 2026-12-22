import { t } from './i18n';

export function errorText(code: string): string {
  const errors: Record<string, string> = t().errors;
  return errors[code] ?? t().errors.server_error;
}
