
import React, { useCallback, useMemo } from 'react';
import { Avatar, AvatarImage, AvatarFallback } from '@/components/ui/avatar';
import { useAvatarImage } from '@/hooks/useAvatarImage';
import { getPlatformSync } from '@/utils/platformUtils';

interface ChatUserAvatarProps {
  userId: string;
  firstName?: string;
  lastName?: string;
  onClick?: () => void;
  size?: 'sm' | 'md' | 'lg' | 'custom';
  className?: string;
}

const ChatUserAvatar = ({ userId, firstName = '', lastName = '', onClick, size = 'md', className }: ChatUserAvatarProps) => {
  // ⭐ Memoize platform detection (prevents 100+ calls in chat lists)
  const platform = useMemo(() => getPlatformSync(), []);

  const sizeClasses = {
    sm: 'h-8 w-8',
    md: 'h-10 w-10', 
    lg: 'h-12 w-12',
    custom: '' // Allow custom sizing via className
  };

  // ⭐ Prevent Android from using raw URLs (forces blob cache)
  const getSafeImageSrc = useCallback((url?: string | null) => {
    if (!url) return "";
    if (url.startsWith("blob:")) return url;
    if (platform === "android") return ""; // block raw URLs on Android
    return url; // iOS/Web OK
  }, [platform]);

  // The member's small picture: shared cache, one batched query for every avatar on screen, thumbnail first.
  const profileImage = useAvatarImage(userId);

  const getInitials = () => {
    return `${firstName?.charAt(0) || ''}${lastName?.charAt(0) || ''}`.toUpperCase();
  };

  return (
    <Avatar 
      className={`${sizeClasses[size]} ${className || ''} ${onClick ? 'cursor-pointer hover:ring-2 hover:ring-blue-400 transition-all' : ''}`}
      onClick={onClick}
    >
      <AvatarImage
        src={getSafeImageSrc(profileImage)}
        alt={`${firstName} ${lastName}`}
        className="h-full w-full object-cover"
      />
      <AvatarFallback className="bg-blue-100 text-blue-700 font-medium">
        {getInitials()}
      </AvatarFallback>
    </Avatar>
  );
};

// ⭐ Prevent unnecessary re-renders (critical for chat lists with 100+ avatars)
export default React.memo(ChatUserAvatar);
