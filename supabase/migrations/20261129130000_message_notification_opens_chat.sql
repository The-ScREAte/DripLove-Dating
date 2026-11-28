-- The in-app "New message" row written for every chat message (trigger on_new_message_notification on chats) had
-- no data, so tapping its in-app banner had no conversation to open and fell back to the Chat list - the "tapping a
-- chat notification doesn't open the chat" report (2026-11-28). It now carries chatId (+ senderId), like the push
-- does, and shows the sender's first name only (it used to expose their last name too).
CREATE OR REPLACE FUNCTION public.create_message_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  receiver_id UUID;
  sender_name TEXT;
BEGIN
  SELECT CASE WHEN m.user1_id = NEW.sender_id THEN m.user2_id ELSE m.user1_id END INTO receiver_id
  FROM public.matches m WHERE m.id = NEW.match_id;

  IF receiver_id IS NULL THEN RETURN NEW; END IF;
  IF EXISTS (SELECT 1 FROM public.blocks b
             WHERE (b.blocker_id = NEW.sender_id AND b.blocked_id = receiver_id)
                OR (b.blocker_id = receiver_id AND b.blocked_id = NEW.sender_id)) THEN
    RETURN NEW;
  END IF;

  SELECT coalesce(nullif(initcap(btrim(first_name)), ''), 'Someone') INTO sender_name
  FROM public.profiles WHERE id = NEW.sender_id;

  INSERT INTO public.notifications (user_id, type, title, message, related_user_id, data)
  VALUES (receiver_id, 'message', 'New message', coalesce(sender_name, 'Someone') || ' sent you a message', NEW.sender_id,
          jsonb_build_object('type', 'message', 'chatId', NEW.match_id::text, 'senderId', NEW.sender_id::text));

  RETURN NEW;
END;
$function$;
