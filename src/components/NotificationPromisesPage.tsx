import { useTranslation } from 'react-i18next';
import { LegalPage } from '@/components/legal/LegalPage';
import NotificationPromises from '@/components/notifications/NotificationPromises';

/** Our seven notification promises, in full. Linked from Account > Notifications and from the legal pages' footer links. */
const NotificationPromisesPage = ({ onBack }: { onBack: () => void }) => {
  const { t } = useTranslation();
  return (
    <LegalPage
      title={t('notifications.promises.pageTitle', 'Our notification promises')}
      onBack={onBack}
      intro={<p>{t('notifications.promises.intro', 'Notifications should help you meet people, not wear you out. These seven promises hold for every notification DripLove sends.')}</p>}
    >
      <NotificationPromises detail />
    </LegalPage>
  );
};

export default NotificationPromisesPage;
