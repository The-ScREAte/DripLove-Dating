import React from 'react';
import { ChevronDown, ChevronUp, Pencil, Save, X } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { accentAlpha, type SectionAccent } from '@/components/profile/sectionAccents';

interface CollapsibleSectionProps {
  title: string;
  isOpen: boolean;
  onToggle: () => void;
  children: React.ReactNode;
  className?: string;
  id?: string;
  /** Shows Edit / Save+Cancel controls in the header (top-right, next to the
      chevron) while the section is open - lets the user edit and save right
      from here instead of scrolling back up to the page's main Edit button. */
  showEditButton?: boolean;
  isEditing?: boolean;
  isSaving?: boolean;
  onEdit?: () => void;
  onSave?: () => void;
  onCancel?: () => void;
  /** Optional soft colour for this section: tints a small icon badge in the
      header and, while open, the card's border and a faint top wash. */
  accent?: SectionAccent;
  /** Icon shown in the header badge (only rendered together with `accent`). */
  icon?: LucideIcon;
  /** Shown right after the title (e.g. a verified badge). */
  titleAdornment?: React.ReactNode;
  /** Shown on the right of the header, before the edit controls (e.g. a photo count). */
  headerRight?: React.ReactNode;
  /** For a section that is always open: no chevron. */
  hideChevron?: boolean;
}

// Each control is a full 44px tap target; the visible circle stays 30px, and the negative
// margin keeps the header's height exactly as it was.
const iconButtonStyle = { width: 44, height: 44, minWidth: 44, minHeight: 44, padding: 0, margin: '-9px -4px' } as const;
const dotClass = 'flex h-[30px] w-[30px] items-center justify-center rounded-full transition-colors';

const CollapsibleSection: React.FC<CollapsibleSectionProps> = ({
  title,
  isOpen,
  onToggle,
  children,
  className = "",
  id,
  showEditButton = false,
  isEditing = false,
  isSaving = false,
  onEdit,
  onSave,
  onCancel,
  accent,
  icon: Icon,
  titleAdornment,
  headerRight,
  hideChevron = false,
}) => {
  const tinted = !!accent && isOpen;
  return (
    <Card
      id={id}
      className={`w-full bg-white/[0.03] border-white/[0.06] shadow-none transition-colors duration-200 ${className}`}
      style={tinted ? {
        borderColor: accentAlpha(accent, 0.22),
        backgroundImage: `linear-gradient(180deg, ${accentAlpha(accent, 0.09)} 0px, ${accentAlpha(accent, 0.025)} 120px, transparent 260px)`,
      } : undefined}
    >
      <CardHeader
        // With a 24px badge the header keeps the same overall height as the
        // plain-text header (py-2.5 + ~22px title line).
        className={`${hideChevron ? '' : 'cursor-pointer hover:bg-white/[0.04]'} transition-colors duration-200 px-5 ${accent && Icon ? 'py-[9px]' : 'py-2.5'}`}
        onClick={onToggle}
      >
        <div className="flex justify-between items-center">
          <CardTitle className="flex items-center gap-2.5 min-w-0 text-[15px] font-semibold text-white/90">
            {accent && Icon && (
              <span
                aria-hidden="true"
                style={{
                  width: 24,
                  height: 24,
                  minWidth: 24,
                  backgroundColor: accentAlpha(accent, isOpen ? 0.2 : 0.13),
                  color: accent.fg,
                }}
                className="flex items-center justify-center rounded-lg shrink-0 transition-colors duration-200"
              >
                <Icon style={{ width: 14, height: 14 }} strokeWidth={2.1} />
              </span>
            )}
            <span className="truncate">{title}</span>
            {titleAdornment}
          </CardTitle>
          <div className="flex items-center gap-2 text-white/80">
            {headerRight}
            {isOpen && showEditButton && (
              isEditing ? (
                <>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onSave?.(); }}
                    disabled={isSaving}
                    aria-label="Save"
                    style={iconButtonStyle}
                    className="group flex items-center justify-center shrink-0 rounded-full text-white disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500/60"
                  >
                    <span className={`${dotClass} bg-emerald-600 group-hover:bg-emerald-700`}>
                      <Save size={14} style={{ width: 14, height: 14 }} aria-hidden="true" />
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onCancel?.(); }}
                    disabled={isSaving}
                    aria-label="Cancel"
                    style={iconButtonStyle}
                    className="group flex items-center justify-center shrink-0 rounded-full text-white disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500/60"
                  >
                    <span className={`${dotClass} bg-red-600 group-hover:bg-red-700`}>
                      <X size={14} style={{ width: 14, height: 14 }} aria-hidden="true" />
                    </span>
                  </button>
                </>
              ) : (
                onEdit && (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onEdit(); }}
                    aria-label="Edit"
                    style={iconButtonStyle}
                    className="group flex items-center justify-center shrink-0 rounded-full text-white/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pink-500/60"
                  >
                    <span className={`${dotClass} bg-white/[0.06] group-hover:bg-white/10`}>
                      <Pencil size={14} style={{ width: 14, height: 14 }} aria-hidden="true" />
                    </span>
                  </button>
                )
              )
            )}
            {!hideChevron && (isOpen ? (
              <ChevronUp className="w-5 h-5" style={accent ? { color: accent.fg } : undefined} />
            ) : (
              <ChevronDown className="w-5 h-5" />
            ))}
          </div>
        </div>
      </CardHeader>

      {isOpen && (
        <CardContent className="px-5 pb-5 pt-0">
          {children}
        </CardContent>
      )}
    </Card>
  );
};

export default CollapsibleSection;
