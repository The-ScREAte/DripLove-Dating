import { Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { NOTIFICATION_PROMISES } from '@/constants/notificationPromises';

/**
 * The seven promises as a compact list of titles: a small check and one line each. `detail` adds the sentence under each
 * title (the Notification promises page); the settings card uses the short form.
 */
const NotificationPromises = ({ detail = false }: { detail?: boolean }) => {
  const { t } = useTranslation();
  return (
    <ul className="space-y-1.5 py-1">
      {NOTIFICATION_PROMISES.map((promise) => (
        <li key={promise.key} className="flex items-start gap-2">
          <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-pink-400" strokeWidth={2.4} aria-hidden="true" />
          <span className="min-w-0">
            <span className={`block leading-tight ${detail ? 'text-sm font-semibold' : 'text-xs font-medium text-white/80'}`}>
              {t(`notifications.promises.${promise.key}.title`, promise.title)}
            </span>
            {detail && <span className="block text-[13px] leading-snug text-white/60">{t(`notifications.promises.${promise.key}.body`, promise.body)}</span>}
          </span>
        </li>
      ))}
    </ul>
  );
};

export default NotificationPromises;
