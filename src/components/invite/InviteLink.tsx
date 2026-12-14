import { useEffect } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { storePendingInviteCode } from '@/services/invite';

/**
 * A friend's invite link opened in a browser (https://www.driplove.love/invite/CODE): keep the code, then carry on to the
 * normal sign-up. The code is handed to the server once the new account is set up (MainApp -> redeemPendingInvite).
 */
const InviteLink = () => {
  const { code } = useParams<{ code: string }>();
  const navigate = useNavigate();
  useEffect(() => {
    if (code) storePendingInviteCode(code);
    navigate('/', { replace: true });
  }, [code, navigate]);
  return null;
};

export default InviteLink;
