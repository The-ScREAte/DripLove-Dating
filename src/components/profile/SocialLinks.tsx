import React from 'react';
import { useTranslation } from 'react-i18next';
import { SOCIAL_LINKS } from '@/constants/socialLinks';
import { SocialIcon } from '@/components/common/SocialIcon';
import { openExternalLink } from '@/utils/openExternalLink';

/** "Follow DripLove" - our social accounts, at the very end of the Profile page. */
const SocialLinks: React.FC = () => {
  const { t } = useTranslation();
  return (
    <section className="mb-6 mt-9 flex flex-col items-center" aria-label={t('profile.followUs', 'Follow DripLove')}>
      <p className="mb-3 text-xs font-medium uppercase tracking-[0.14em] text-white/40">
        {t('profile.followUs', 'Follow DripLove')}
      </p>
      <ul className="flex items-center justify-center gap-4">
        {SOCIAL_LINKS.map((s) => (
          <li key={s.id}>
            <a
              href={s.href}
              target="_blank"
              rel="noopener noreferrer"
              onClick={(e) => {
                e.preventDefault();
                void openExternalLink(s.href);
              }}
              aria-label={t('profile.followOn', { network: s.name, defaultValue: `DripLove on ${s.name}` })}
              className="grid h-12 w-12 place-items-center rounded-full border border-white/10 bg-white/[0.06] text-white/85 transition-[transform,background-color,color] duration-150 hover:bg-white/[0.1] hover:text-white active:scale-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white/70"
            >
              <SocialIcon id={s.id} />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
};

export default React.memo(SocialLinks);
