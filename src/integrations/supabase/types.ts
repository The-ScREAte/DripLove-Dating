export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  // Allows to automatically instantiate createClient with right options
  // instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
  __InternalSupabase: {
    PostgrestVersion: "12.2.3"
  }
  public: {
    Tables: {
      admin_actions: {
        Row: {
          action_type: string
          admin_id: string | null
          created_at: string | null
          details: Json | null
          id: string
          target_user_id: string | null
          target_user_id_2: string | null
        }
        ComputedFields: never
        Insert: {
          action_type: string
          admin_id?: string | null
          created_at?: string | null
          details?: Json | null
          id?: string
          target_user_id?: string | null
          target_user_id_2?: string | null
        }
        Update: {
          action_type?: string
          admin_id?: string | null
          created_at?: string | null
          details?: Json | null
          id?: string
          target_user_id?: string | null
          target_user_id_2?: string | null
        }
        Relationships: []
      }
      admin_stats_counters: {
        Row: {
          count: number
          metric: string
        }
        ComputedFields: never
        Insert: {
          count?: number
          metric: string
        }
        Update: {
          count?: number
          metric?: string
        }
        Relationships: []
      }
      ads: {
        Row: {
          about: string
          budget_per_day: number | null
          business_name: string | null
          campaign_ends_at: string | null
          campaign_started_at: string | null
          clicks: number
          contact_email: string | null
          contact_phone: string | null
          contact_phone_country: string | null
          created_at: string
          created_by: string | null
          duration_days: number | null
          estimated_impressions_max: number | null
          estimated_impressions_min: number | null
          id: string
          image_url: string
          impressions: number
          is_active: boolean
          link: string | null
          link_as: string | null
          media_type: string
          name: string
          placement: string
          stripe_payment_intent_id: string | null
          target_age_max: number | null
          target_age_min: number | null
          target_countries: string[] | null
          target_genders: string[]
          total_budget: number | null
          video_url: string | null
        }
        ComputedFields: never
        Insert: {
          about: string
          budget_per_day?: number | null
          business_name?: string | null
          campaign_ends_at?: string | null
          campaign_started_at?: string | null
          clicks?: number
          contact_email?: string | null
          contact_phone?: string | null
          contact_phone_country?: string | null
          created_at?: string
          created_by?: string | null
          duration_days?: number | null
          estimated_impressions_max?: number | null
          estimated_impressions_min?: number | null
          id?: string
          image_url: string
          impressions?: number
          is_active?: boolean
          link?: string | null
          link_as?: string | null
          media_type?: string
          name: string
          placement?: string
          stripe_payment_intent_id?: string | null
          target_age_max?: number | null
          target_age_min?: number | null
          target_countries?: string[] | null
          target_genders?: string[]
          total_budget?: number | null
          video_url?: string | null
        }
        Update: {
          about?: string
          budget_per_day?: number | null
          business_name?: string | null
          campaign_ends_at?: string | null
          campaign_started_at?: string | null
          clicks?: number
          contact_email?: string | null
          contact_phone?: string | null
          contact_phone_country?: string | null
          created_at?: string
          created_by?: string | null
          duration_days?: number | null
          estimated_impressions_max?: number | null
          estimated_impressions_min?: number | null
          id?: string
          image_url?: string
          impressions?: number
          is_active?: boolean
          link?: string | null
          link_as?: string | null
          media_type?: string
          name?: string
          placement?: string
          stripe_payment_intent_id?: string | null
          target_age_max?: number | null
          target_age_min?: number | null
          target_countries?: string[] | null
          target_genders?: string[]
          total_budget?: number | null
          video_url?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ads_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      advertiser_profiles: {
        Row: {
          business_name: string
          card_brand: string | null
          card_last4: string | null
          contact_email: string
          contact_phone: string
          contact_phone_country: string
          created_at: string
          id: string
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          stripe_customer_id: string | null
          stripe_payment_method_id: string | null
          terms_accepted_at: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          business_name: string
          card_brand?: string | null
          card_last4?: string | null
          contact_email: string
          contact_phone: string
          contact_phone_country: string
          created_at?: string
          id: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          stripe_customer_id?: string | null
          stripe_payment_method_id?: string | null
          terms_accepted_at?: string
          updated_at?: string
        }
        Update: {
          business_name?: string
          card_brand?: string | null
          card_last4?: string | null
          contact_email?: string
          contact_phone?: string
          contact_phone_country?: string
          created_at?: string
          id?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          stripe_customer_id?: string | null
          stripe_payment_method_id?: string | null
          terms_accepted_at?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "advertiser_profiles_id_fkey"
            columns: ["id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "advertiser_profiles_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      app_feedback: {
        Row: {
          created_at: string
          id: string
          message: string
          source: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          message: string
          source?: string
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          message?: string
          source?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "app_feedback_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      app_settings: {
        Row: {
          created_at: string
          id: string
          updated_at: string
          value: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id: string
          updated_at?: string
          value?: NonNullable<Json>
        }
        Update: {
          created_at?: string
          id?: string
          updated_at?: string
          value?: NonNullable<Json>
        }
        Relationships: []
      }
      app_update_config: {
        Row: {
          android_version: string | null
          app_store_url: string | null
          created_at: string
          current_version: string
          id: string
          ios_version: string | null
          is_enabled: boolean
          play_store_url: string | null
          target_platform: string
          universal_link: string | null
          update_message: string | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          android_version?: string | null
          app_store_url?: string | null
          created_at?: string
          current_version?: string
          id?: string
          ios_version?: string | null
          is_enabled?: boolean
          play_store_url?: string | null
          target_platform?: string
          universal_link?: string | null
          update_message?: string | null
          updated_at?: string
        }
        Update: {
          android_version?: string | null
          app_store_url?: string | null
          created_at?: string
          current_version?: string
          id?: string
          ios_version?: string | null
          is_enabled?: boolean
          play_store_url?: string | null
          target_platform?: string
          universal_link?: string | null
          update_message?: string | null
          updated_at?: string
        }
        Relationships: []
      }
      auth_attempts: {
        Row: {
          created_at: string
          id: number
          key: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: number
          key: string
        }
        Update: {
          created_at?: string
          id?: number
          key?: string
        }
        Relationships: []
      }
      background_worker_locks: {
        Row: {
          locked_until: string
          name: string
        }
        ComputedFields: never
        Insert: {
          locked_until?: string
          name: string
        }
        Update: {
          locked_until?: string
          name?: string
        }
        Relationships: []
      }
      blocks: {
        Row: {
          blocked_id: string
          blocker_id: string
          created_at: string
          id: string
          reason: string | null
        }
        ComputedFields: never
        Insert: {
          blocked_id: string
          blocker_id: string
          created_at?: string
          id?: string
          reason?: string | null
        }
        Update: {
          blocked_id?: string
          blocker_id?: string
          created_at?: string
          id?: string
          reason?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "blocks_blocked_id_fkey"
            columns: ["blocked_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "blocks_blocker_id_fkey"
            columns: ["blocker_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      boost_nudge_log: {
        Row: {
          dedupe_key: string
          local_day: string
          sent_at: string
          user_id: string
          variant: number
        }
        ComputedFields: never
        Insert: {
          dedupe_key: string
          local_day: string
          sent_at?: string
          user_id: string
          variant: number
        }
        Update: {
          dedupe_key?: string
          local_day?: string
          sent_at?: string
          user_id?: string
          variant?: number
        }
        Relationships: [
          {
            foreignKeyName: "boost_nudge_log_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      boost_sessions: {
        Row: {
          baseline_views: number
          boost_id: string | null
          created_at: string
          ended_at: string | null
          extended: boolean
          id: string
          likes_received: number
          member_id: string
          refunded: boolean
          result: Json | null
          scheduled_for: string | null
          started_at: string | null
          status: string
          views_delivered: number
        }
        ComputedFields: never
        Insert: {
          baseline_views?: number
          boost_id?: string | null
          created_at?: string
          ended_at?: string | null
          extended?: boolean
          id?: string
          likes_received?: number
          member_id: string
          refunded?: boolean
          result?: Json | null
          scheduled_for?: string | null
          started_at?: string | null
          status?: string
          views_delivered?: number
        }
        Update: {
          baseline_views?: number
          boost_id?: string | null
          created_at?: string
          ended_at?: string | null
          extended?: boolean
          id?: string
          likes_received?: number
          member_id?: string
          refunded?: boolean
          result?: Json | null
          scheduled_for?: string | null
          started_at?: string | null
          status?: string
          views_delivered?: number
        }
        Relationships: []
      }
      broadcast_campaigns: {
        Row: {
          admin_id: string | null
          created_at: string | null
          email_fallback: boolean
          emailed_sends: number
          failed_sends: number | null
          id: string
          message: string
          notification_type: string | null
          occurrence_at: string | null
          occurrence_date: string | null
          occurrence_time: string | null
          save_to_profile: boolean
          scheduled_broadcast_id: string | null
          skipped_sends: number
          status: string | null
          successful_sends: number | null
          target_countries: string[] | null
          title: string
          total_recipients: number | null
          updated_at: string | null
          waiting_sends: number
        }
        ComputedFields: never
        Insert: {
          admin_id?: string | null
          created_at?: string | null
          email_fallback?: boolean
          emailed_sends?: number
          failed_sends?: number | null
          id?: string
          message: string
          notification_type?: string | null
          occurrence_at?: string | null
          occurrence_date?: string | null
          occurrence_time?: string | null
          save_to_profile?: boolean
          scheduled_broadcast_id?: string | null
          skipped_sends?: number
          status?: string | null
          successful_sends?: number | null
          target_countries?: string[] | null
          title: string
          total_recipients?: number | null
          updated_at?: string | null
          waiting_sends?: number
        }
        Update: {
          admin_id?: string | null
          created_at?: string | null
          email_fallback?: boolean
          emailed_sends?: number
          failed_sends?: number | null
          id?: string
          message?: string
          notification_type?: string | null
          occurrence_at?: string | null
          occurrence_date?: string | null
          occurrence_time?: string | null
          save_to_profile?: boolean
          scheduled_broadcast_id?: string | null
          skipped_sends?: number
          status?: string | null
          successful_sends?: number | null
          target_countries?: string[] | null
          title?: string
          total_recipients?: number | null
          updated_at?: string | null
          waiting_sends?: number
        }
        Relationships: [
          {
            foreignKeyName: "broadcast_campaigns_admin_id_fkey"
            columns: ["admin_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      broadcast_recipients: {
        Row: {
          campaign_id: string | null
          created_at: string | null
          error_message: string | null
          follow_up: boolean
          id: string
          moved_count: number
          must_send: boolean
          next_attempt_at: string | null
          processing_started_at: string | null
          profile_deleted_at: string | null
          profile_read_at: string | null
          retry_count: number | null
          sent_at: string | null
          status: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          campaign_id?: string | null
          created_at?: string | null
          error_message?: string | null
          follow_up?: boolean
          id?: string
          moved_count?: number
          must_send?: boolean
          next_attempt_at?: string | null
          processing_started_at?: string | null
          profile_deleted_at?: string | null
          profile_read_at?: string | null
          retry_count?: number | null
          sent_at?: string | null
          status?: string | null
          user_id?: string | null
        }
        Update: {
          campaign_id?: string | null
          created_at?: string | null
          error_message?: string | null
          follow_up?: boolean
          id?: string
          moved_count?: number
          must_send?: boolean
          next_attempt_at?: string | null
          processing_started_at?: string | null
          profile_deleted_at?: string | null
          profile_read_at?: string | null
          retry_count?: number | null
          sent_at?: string | null
          status?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "broadcast_recipients_campaign_id_fkey"
            columns: ["campaign_id"]
            isOneToOne: false
            referencedRelation: "broadcast_campaigns"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "broadcast_recipients_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      candidate_cache: {
        Row: {
          candidate_id: string
          computed_at: string
          mutual_fit: number
          viewer_id: string
        }
        ComputedFields: never
        Insert: {
          candidate_id: string
          computed_at?: string
          mutual_fit: number
          viewer_id: string
        }
        Update: {
          candidate_id?: string
          computed_at?: string
          mutual_fit?: number
          viewer_id?: string
        }
        Relationships: []
      }
      card_views: {
        Row: {
          counted: boolean | null
          deck_id: string | null
          id: number
          is_test: boolean
          on_screen_ms: number
          position: number | null
          shown_at: string
          shown_id: string
          slot_type: string | null
          viewer_id: string
        }
        ComputedFields: never
        Insert: {
          counted?: never
          deck_id?: string | null
          id?: never
          is_test?: boolean
          on_screen_ms?: number
          position?: number | null
          shown_at?: string
          shown_id: string
          slot_type?: string | null
          viewer_id: string
        }
        Update: {
          counted?: never
          deck_id?: string | null
          id?: never
          is_test?: boolean
          on_screen_ms?: number
          position?: number | null
          shown_at?: string
          shown_id?: string
          slot_type?: string | null
          viewer_id?: string
        }
        Relationships: []
      }
      chats: {
        Row: {
          created_at: string
          deleted_for: string[] | null
          id: string
          is_read: boolean | null
          match_id: string
          message: string
          recipient_id: string | null
          reply_to: string | null
          sender_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          deleted_for?: string[] | null
          id?: string
          is_read?: boolean | null
          match_id: string
          message: string
          recipient_id?: string | null
          reply_to?: string | null
          sender_id: string
        }
        Update: {
          created_at?: string
          deleted_for?: string[] | null
          id?: string
          is_read?: boolean | null
          match_id?: string
          message?: string
          recipient_id?: string | null
          reply_to?: string | null
          sender_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "chats_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chats_recipient_id_fkey"
            columns: ["recipient_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chats_reply_to_fkey"
            columns: ["reply_to"]
            isOneToOne: false
            referencedRelation: "chats"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "chats_sender_id_fkey"
            columns: ["sender_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      circle_row_batches: {
        Row: {
          profile_ids: string[]
          row_key: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          profile_ids?: string[]
          row_key: string
          updated_at?: string
          user_id: string
        }
        Update: {
          profile_ids?: string[]
          row_key?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      circle_row_cooldowns: {
        Row: {
          exhausted_at: string
          row_key: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          exhausted_at?: string
          row_key: string
          user_id: string
        }
        Update: {
          exhausted_at?: string
          row_key?: string
          user_id?: string
        }
        Relationships: []
      }
      circle_up_queue: {
        Row: {
          created_at: string
          session_id: string | null
          share_settings: NonNullable<Json>
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          session_id?: string | null
          share_settings?: NonNullable<Json>
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          session_id?: string | null
          share_settings?: NonNullable<Json>
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "circle_up_queue_session_id_fkey"
            columns: ["session_id"]
            isOneToOne: false
            referencedRelation: "circle_up_sessions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "circle_up_queue_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      circle_up_sessions: {
        Row: {
          accepted_at: string | null
          created_at: string
          ended_at: string | null
          ended_reason: string | null
          id: string
          livekit_room_name: string | null
          status: string
          user_a: string
          user_a_decision: string
          user_b: string
          user_b_decision: string
        }
        ComputedFields: never
        Insert: {
          accepted_at?: string | null
          created_at?: string
          ended_at?: string | null
          ended_reason?: string | null
          id?: string
          livekit_room_name?: string | null
          status?: string
          user_a: string
          user_a_decision?: string
          user_b: string
          user_b_decision?: string
        }
        Update: {
          accepted_at?: string | null
          created_at?: string
          ended_at?: string | null
          ended_reason?: string | null
          id?: string
          livekit_room_name?: string | null
          status?: string
          user_a?: string
          user_a_decision?: string
          user_b?: string
          user_b_decision?: string
        }
        Relationships: [
          {
            foreignKeyName: "circle_up_sessions_user_a_fkey"
            columns: ["user_a"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "circle_up_sessions_user_b_fkey"
            columns: ["user_b"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      country_centroids: {
        Row: {
          code: string
          lat: number
          lon: number
          name: string
        }
        ComputedFields: never
        Insert: {
          code: string
          lat: number
          lon: number
          name: string
        }
        Update: {
          code?: string
          lat?: number
          lon?: number
          name?: string
        }
        Relationships: []
      }
      daily_active_stats: {
        Row: {
          active_count: number
          created_at: string | null
          id: string
          stat_date: string
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          active_count?: number
          created_at?: string | null
          id?: string
          stat_date: string
          updated_at?: string | null
        }
        Update: {
          active_count?: number
          created_at?: string | null
          id?: string
          stat_date?: string
          updated_at?: string | null
        }
        Relationships: []
      }
      deck_builds: {
        Row: {
          built_at: string
          built_ms: number | null
          cards: number | null
          deck_id: string | null
          error: string | null
          fallback: boolean
          id: number
          mode: string | null
          slots: Json | null
          viewer_id: string
        }
        ComputedFields: never
        Insert: {
          built_at?: string
          built_ms?: number | null
          cards?: number | null
          deck_id?: string | null
          error?: string | null
          fallback?: boolean
          id?: never
          mode?: string | null
          slots?: Json | null
          viewer_id: string
        }
        Update: {
          built_at?: string
          built_ms?: number | null
          cards?: number | null
          deck_id?: string | null
          error?: string | null
          fallback?: boolean
          id?: never
          mode?: string | null
          slots?: Json | null
          viewer_id?: string
        }
        Relationships: []
      }
      deck_config: {
        Row: {
          key: string
          updated_at: string
          value: NonNullable<Json>
        }
        ComputedFields: never
        Insert: {
          key: string
          updated_at?: string
          value: NonNullable<Json>
        }
        Update: {
          key?: string
          updated_at?: string
          value?: NonNullable<Json>
        }
        Relationships: []
      }
      deck_swipes: {
        Row: {
          chance_shown: number | null
          created_at: string
          deck_id: string | null
          id: number
          is_test: boolean
          liked: boolean
          position: number | null
          shown_id: string
          slot_type: string | null
          viewer_id: string
        }
        ComputedFields: never
        Insert: {
          chance_shown?: number | null
          created_at?: string
          deck_id?: string | null
          id?: never
          is_test?: boolean
          liked: boolean
          position?: number | null
          shown_id: string
          slot_type?: string | null
          viewer_id: string
        }
        Update: {
          chance_shown?: number | null
          created_at?: string
          deck_id?: string | null
          id?: never
          is_test?: boolean
          liked?: boolean
          position?: number | null
          shown_id?: string
          slot_type?: string | null
          viewer_id?: string
        }
        Relationships: []
      }
      deleted_account_emails: {
        Row: {
          country_code: string | null
          deleted_at: string
          email: string
          former_user_id: string
          id: string
        }
        ComputedFields: never
        Insert: {
          country_code?: string | null
          deleted_at?: string
          email: string
          former_user_id: string
          id?: string
        }
        Update: {
          country_code?: string | null
          deleted_at?: string
          email?: string
          former_user_id?: string
          id?: string
        }
        Relationships: []
      }
      discover_feed_events: {
        Row: {
          created_at: string
          direction: string | null
          event_type: string
          id: string
          liker_id: string
          liker_last_active_days: number | null
          mechanism: string
          position_in_deck: number | null
          resulted_in_match: boolean | null
          viewer_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          direction?: string | null
          event_type: string
          id?: string
          liker_id: string
          liker_last_active_days?: number | null
          mechanism: string
          position_in_deck?: number | null
          resulted_in_match?: boolean | null
          viewer_id: string
        }
        Update: {
          created_at?: string
          direction?: string | null
          event_type?: string
          id?: string
          liker_id?: string
          liker_last_active_days?: number | null
          mechanism?: string
          position_in_deck?: number | null
          resulted_in_match?: boolean | null
          viewer_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "discover_feed_events_liker_id_fkey"
            columns: ["liker_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "discover_feed_events_viewer_id_fkey"
            columns: ["viewer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      drip_picks: {
        Row: {
          created_at: string
          expires_at: string
          id: string
          member_a: string
          member_b: string
          mutual_fit: number
          outcome: string
          pick_date: string
          proposer_side: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          expires_at: string
          id?: string
          member_a: string
          member_b: string
          mutual_fit: number
          outcome?: string
          pick_date: string
          proposer_side?: string | null
        }
        Update: {
          created_at?: string
          expires_at?: string
          id?: string
          member_a?: string
          member_b?: string
          mutual_fit?: number
          outcome?: string
          pick_date?: string
          proposer_side?: string | null
        }
        Relationships: []
      }
      email_account_usage: {
        Row: {
          account_email: string
          send_date: string
          sent_count: number
        }
        ComputedFields: never
        Insert: {
          account_email: string
          send_date: string
          sent_count?: number
        }
        Update: {
          account_email?: string
          send_date?: string
          sent_count?: number
        }
        Relationships: []
      }
      email_broadcast_history: {
        Row: {
          admin_id: string | null
          created_at: string | null
          error_details: Json | null
          failed_sends: number
          id: string
          message: string
          occurrence_at: string | null
          occurrence_date: string | null
          occurrence_time: string | null
          push_campaign_id: string | null
          recipient_count: number
          recipient_filter: string | null
          scheduled_broadcast_id: string | null
          status: string
          subject: string
          successful_sends: number
          target_countries: string[] | null
        }
        ComputedFields: never
        Insert: {
          admin_id?: string | null
          created_at?: string | null
          error_details?: Json | null
          failed_sends?: number
          id?: string
          message: string
          occurrence_at?: string | null
          occurrence_date?: string | null
          occurrence_time?: string | null
          push_campaign_id?: string | null
          recipient_count?: number
          recipient_filter?: string | null
          scheduled_broadcast_id?: string | null
          status?: string
          subject: string
          successful_sends?: number
          target_countries?: string[] | null
        }
        Update: {
          admin_id?: string | null
          created_at?: string | null
          error_details?: Json | null
          failed_sends?: number
          id?: string
          message?: string
          occurrence_at?: string | null
          occurrence_date?: string | null
          occurrence_time?: string | null
          push_campaign_id?: string | null
          recipient_count?: number
          recipient_filter?: string | null
          scheduled_broadcast_id?: string | null
          status?: string
          subject?: string
          successful_sends?: number
          target_countries?: string[] | null
        }
        Relationships: [
          {
            foreignKeyName: "email_broadcast_history_admin_id_fkey"
            columns: ["admin_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      email_send_queue: {
        Row: {
          account_email: string | null
          attempt_count: number
          broadcast_id: string | null
          created_at: string | null
          error: string | null
          expires_at: string | null
          failure_type: string | null
          html: string | null
          id: string
          kind: string
          next_attempt_at: string | null
          preheader: string | null
          priority: number
          recipient: string
          sent_at: string | null
          status: string
          subject: string | null
          text_body: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          account_email?: string | null
          attempt_count?: number
          broadcast_id?: string | null
          created_at?: string | null
          error?: string | null
          expires_at?: string | null
          failure_type?: string | null
          html?: string | null
          id?: string
          kind?: string
          next_attempt_at?: string | null
          preheader?: string | null
          priority?: number
          recipient: string
          sent_at?: string | null
          status?: string
          subject?: string | null
          text_body?: string | null
          user_id?: string | null
        }
        Update: {
          account_email?: string | null
          attempt_count?: number
          broadcast_id?: string | null
          created_at?: string | null
          error?: string | null
          expires_at?: string | null
          failure_type?: string | null
          html?: string | null
          id?: string
          kind?: string
          next_attempt_at?: string | null
          preheader?: string | null
          priority?: number
          recipient?: string
          sent_at?: string | null
          status?: string
          subject?: string | null
          text_body?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "email_send_queue_broadcast_id_fkey"
            columns: ["broadcast_id"]
            isOneToOne: false
            referencedRelation: "email_broadcast_history"
            referencedColumns: ["id"]
          },
        ]
      }
      email_sender_health: {
        Row: {
          account_email: string
          consecutive_failures: number
          last_checked_at: string | null
          last_error: string | null
          last_success_at: string | null
          next_check_at: string | null
          pause_reason: string | null
          paused_at: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          account_email: string
          consecutive_failures?: number
          last_checked_at?: string | null
          last_error?: string | null
          last_success_at?: string | null
          next_check_at?: string | null
          pause_reason?: string | null
          paused_at?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          account_email?: string
          consecutive_failures?: number
          last_checked_at?: string | null
          last_error?: string | null
          last_success_at?: string | null
          next_check_at?: string | null
          pause_reason?: string | null
          paused_at?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      email_suppression_list: {
        Row: {
          broadcast_id: string | null
          created_at: string
          email: string
          last_error: string | null
          reason: string
          released_at: string | null
          released_reason: string | null
        }
        ComputedFields: never
        Insert: {
          broadcast_id?: string | null
          created_at?: string
          email: string
          last_error?: string | null
          reason: string
          released_at?: string | null
          released_reason?: string | null
        }
        Update: {
          broadcast_id?: string | null
          created_at?: string
          email?: string
          last_error?: string | null
          reason?: string
          released_at?: string | null
          released_reason?: string | null
        }
        Relationships: []
      }
      enabled_countries: {
        Row: {
          country_code: string
          country_name: string
          created_at: string
          id: string
          is_enabled: boolean
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          country_code: string
          country_name: string
          created_at?: string
          id?: string
          is_enabled?: boolean
          updated_at?: string
        }
        Update: {
          country_code?: string
          country_name?: string
          created_at?: string
          id?: string
          is_enabled?: boolean
          updated_at?: string
        }
        Relationships: []
      }
      feed_boosts: {
        Row: {
          boost_until: string
          boosted_by: string | null
          created_at: string
          reason: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          boost_until: string
          boosted_by?: string | null
          created_at?: string
          reason?: string
          user_id: string
        }
        Update: {
          boost_until?: string
          boosted_by?: string | null
          created_at?: string
          reason?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "feed_boosts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      group_stats: {
        Row: {
          avg_daily_views: number
          floor: number
          floor_adjust: number
          floor_shortfall: number
          group_id: string
          median_views_7d: number
          members: number
          needs_alert: boolean
          stat_date: string
        }
        ComputedFields: never
        Insert: {
          avg_daily_views?: number
          floor?: number
          floor_adjust?: number
          floor_shortfall?: number
          group_id: string
          median_views_7d?: number
          members?: number
          needs_alert?: boolean
          stat_date: string
        }
        Update: {
          avg_daily_views?: number
          floor?: number
          floor_adjust?: number
          floor_shortfall?: number
          group_id?: string
          median_views_7d?: number
          members?: number
          needs_alert?: boolean
          stat_date?: string
        }
        Relationships: []
      }
      iap_notification_log: {
        Row: {
          notification_id: string
          processed_at: string
          provider: string
        }
        ComputedFields: never
        Insert: {
          notification_id: string
          processed_at?: string
          provider: string
        }
        Update: {
          notification_id?: string
          processed_at?: string
          provider?: string
        }
        Relationships: []
      }
      icebreaker_quota: {
        Row: {
          used: number
          user_id: string
          window_start: string
        }
        ComputedFields: never
        Insert: {
          used?: number
          user_id: string
          window_start?: string
        }
        Update: {
          used?: number
          user_id?: string
          window_start?: string
        }
        Relationships: [
          {
            foreignKeyName: "icebreaker_quota_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      icebreakers: {
        Row: {
          created_at: string
          created_like: boolean
          expires_at: string
          id: string
          match_id: string | null
          message: string
          recipient_id: string
          reminded_at: string | null
          responded_at: string | null
          sender_id: string
          status: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          created_like?: boolean
          expires_at?: string
          id?: string
          match_id?: string | null
          message: string
          recipient_id: string
          reminded_at?: string | null
          responded_at?: string | null
          sender_id: string
          status?: string
        }
        Update: {
          created_at?: string
          created_like?: boolean
          expires_at?: string
          id?: string
          match_id?: string | null
          message?: string
          recipient_id?: string
          reminded_at?: string | null
          responded_at?: string | null
          sender_id?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "icebreakers_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "icebreakers_recipient_id_fkey"
            columns: ["recipient_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "icebreakers_sender_id_fkey"
            columns: ["sender_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      influencer_commissions: {
        Row: {
          commission_amount: number
          commission_percentage: number
          created_at: string | null
          deduction_number: number
          id: string
          payment_amount: number
          payment_id: string
          promo_code_id: string
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          commission_amount: number
          commission_percentage: number
          created_at?: string | null
          deduction_number?: number
          id?: string
          payment_amount: number
          payment_id: string
          promo_code_id: string
          user_id?: string | null
        }
        Update: {
          commission_amount?: number
          commission_percentage?: number
          created_at?: string | null
          deduction_number?: number
          id?: string
          payment_amount?: number
          payment_id?: string
          promo_code_id?: string
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "influencer_commissions_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "subscription_payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influencer_commissions_promo_code_id_fkey"
            columns: ["promo_code_id"]
            isOneToOne: false
            referencedRelation: "promo_codes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "influencer_commissions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      internal_secrets: {
        Row: {
          created_at: string
          key: string
          value: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          key: string
          value: string
        }
        Update: {
          created_at?: string
          key?: string
          value?: string
        }
        Relationships: []
      }
      like_reminder_log: {
        Row: {
          dedupe_key: string
          id: number
          liker_id: string
          local_day: string
          sent_at: string
          slot: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          dedupe_key: string
          id?: number
          liker_id: string
          local_day: string
          sent_at?: string
          slot: number
          user_id: string
        }
        Update: {
          dedupe_key?: string
          id?: number
          liker_id?: string
          local_day?: string
          sent_at?: string
          slot?: number
          user_id?: string
        }
        Relationships: []
      }
      likes: {
        Row: {
          created_at: string
          id: string
          liked_id: string
          liker_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          liked_id: string
          liker_id: string
        }
        Update: {
          created_at?: string
          id?: string
          liked_id?: string
          liker_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "likes_liked_id_fkey"
            columns: ["liked_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "likes_liker_id_fkey"
            columns: ["liker_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      location_checks: {
        Row: {
          blocked: boolean
          created_at: string
          id: number
          ip_country: string | null
          ip_hash: string
          reason: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          blocked: boolean
          created_at?: string
          id?: never
          ip_country?: string | null
          ip_hash: string
          reason?: string | null
          user_id?: string | null
        }
        Update: {
          blocked?: boolean
          created_at?: string
          id?: never
          ip_country?: string | null
          ip_hash?: string
          reason?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "location_checks_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      match_cooldowns: {
        Row: {
          created_at: string
          expires_at: string
          id: string
          user1_id: string
          user2_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          expires_at: string
          id?: string
          user1_id: string
          user2_id: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          id?: string
          user1_id?: string
          user2_id?: string
        }
        Relationships: []
      }
      match_nudge_log: {
        Row: {
          local_day: string
          match_id: string
          sent_at: string
          user_id: string
          variant: number | null
        }
        ComputedFields: never
        Insert: {
          local_day: string
          match_id: string
          sent_at?: string
          user_id: string
          variant?: number | null
        }
        Update: {
          local_day?: string
          match_id?: string
          sent_at?: string
          user_id?: string
          variant?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "match_nudge_log_match_id_fkey"
            columns: ["match_id"]
            isOneToOne: false
            referencedRelation: "matches"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "match_nudge_log_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      matches: {
        Row: {
          created_at: string
          dormancy_check_asked_at: string | null
          first_message_at: string | null
          id: string
          last_msg_at: string | null
          nudge_sent_at: string | null
          user1_heading_somewhere: boolean | null
          user1_id: string
          user1_unread_count: number | null
          user2_heading_somewhere: boolean | null
          user2_id: string
          user2_unread_count: number | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          dormancy_check_asked_at?: string | null
          first_message_at?: string | null
          id?: string
          last_msg_at?: string | null
          nudge_sent_at?: string | null
          user1_heading_somewhere?: boolean | null
          user1_id: string
          user1_unread_count?: number | null
          user2_heading_somewhere?: boolean | null
          user2_id: string
          user2_unread_count?: number | null
        }
        Update: {
          created_at?: string
          dormancy_check_asked_at?: string | null
          first_message_at?: string | null
          id?: string
          last_msg_at?: string | null
          nudge_sent_at?: string | null
          user1_heading_somewhere?: boolean | null
          user1_id?: string
          user1_unread_count?: number | null
          user2_heading_somewhere?: boolean | null
          user2_id?: string
          user2_unread_count?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "matches_user1_id_fkey"
            columns: ["user1_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "matches_user2_id_fkey"
            columns: ["user2_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      member_stats: {
        Row: {
          active_days_7d: number
          below_floor: boolean
          dry_spell: boolean
          effort_mult: number
          effort_score: number
          group_id: string | null
          help_mult: number
          last_match_at: string | null
          likes_waiting: number
          member_id: string
          need_mult: number
          overload_mult: number
          replies_waiting: number
          stat_date: string
          swipes_since_match: number
          views_7d: number
          views_today: number
        }
        ComputedFields: never
        Insert: {
          active_days_7d?: number
          below_floor?: boolean
          dry_spell?: boolean
          effort_mult?: number
          effort_score?: number
          group_id?: string | null
          help_mult?: number
          last_match_at?: string | null
          likes_waiting?: number
          member_id: string
          need_mult?: number
          overload_mult?: number
          replies_waiting?: number
          stat_date: string
          swipes_since_match?: number
          views_7d?: number
          views_today?: number
        }
        Update: {
          active_days_7d?: number
          below_floor?: boolean
          dry_spell?: boolean
          effort_mult?: number
          effort_score?: number
          group_id?: string | null
          help_mult?: number
          last_match_at?: string | null
          likes_waiting?: number
          member_id?: string
          need_mult?: number
          overload_mult?: number
          replies_waiting?: number
          stat_date?: string
          swipes_since_match?: number
          views_7d?: number
          views_today?: number
        }
        Relationships: []
      }
      notification_email_queue: {
        Row: {
          body: string | null
          channel: string | null
          created_at: string
          data: NonNullable<Json>
          handled_at: string | null
          id: number
          kind: string
          reason: string | null
          sent_at: string | null
          status: string
          title: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          body?: string | null
          channel?: string | null
          created_at?: string
          data?: NonNullable<Json>
          handled_at?: string | null
          id?: number
          kind: string
          reason?: string | null
          sent_at?: string | null
          status?: string
          title?: string | null
          user_id: string
        }
        Update: {
          body?: string | null
          channel?: string | null
          created_at?: string
          data?: NonNullable<Json>
          handled_at?: string | null
          id?: number
          kind?: string
          reason?: string | null
          sent_at?: string | null
          status?: string
          title?: string | null
          user_id?: string
        }
        Relationships: []
      }
      notifications: {
        Row: {
          category: string | null
          created_at: string
          data: NonNullable<Json>
          id: string
          is_read: boolean
          kind: string | null
          message: string
          opened_at: string | null
          related_user_id: string | null
          title: string
          type: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          category?: string | null
          created_at?: string
          data?: NonNullable<Json>
          id?: string
          is_read?: boolean
          kind?: string | null
          message: string
          opened_at?: string | null
          related_user_id?: string | null
          title: string
          type: string
          user_id: string
        }
        Update: {
          category?: string | null
          created_at?: string
          data?: NonNullable<Json>
          id?: string
          is_read?: boolean
          kind?: string | null
          message?: string
          opened_at?: string | null
          related_user_id?: string | null
          title?: string
          type?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "notifications_related_user_id_fkey"
            columns: ["related_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "notifications_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      passes: {
        Row: {
          id: string
          passed_at: string | null
          passed_id: string | null
          passer_id: string | null
        }
        ComputedFields: never
        Insert: {
          id?: string
          passed_at?: string | null
          passed_id?: string | null
          passer_id?: string | null
        }
        Update: {
          id?: string
          passed_at?: string | null
          passed_id?: string | null
          passer_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "passes_passed_id_fkey"
            columns: ["passed_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "passes_passer_id_fkey"
            columns: ["passer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      payment_config: {
        Row: {
          africa_discount_usd: number | null
          country_prices: Json | null
          created_at: string
          currency: string
          default_international_currency: string | null
          default_international_price: number | null
          enabled_countries: Json | null
          gold_price: number | null
          gold_week_price: number | null
          id: string
          payment_methods: NonNullable<Json>
          paystack_plan_code: string | null
          premium_price: number
          premium_price_monthly: number | null
          silver_week_price: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          africa_discount_usd?: number | null
          country_prices?: Json | null
          created_at?: string
          currency?: string
          default_international_currency?: string | null
          default_international_price?: number | null
          enabled_countries?: Json | null
          gold_price?: number | null
          gold_week_price?: number | null
          id?: string
          payment_methods?: NonNullable<Json>
          paystack_plan_code?: string | null
          premium_price?: number
          premium_price_monthly?: number | null
          silver_week_price?: number | null
          updated_at?: string
        }
        Update: {
          africa_discount_usd?: number | null
          country_prices?: Json | null
          created_at?: string
          currency?: string
          default_international_currency?: string | null
          default_international_price?: number | null
          enabled_countries?: Json | null
          gold_price?: number | null
          gold_week_price?: number | null
          id?: string
          payment_methods?: NonNullable<Json>
          paystack_plan_code?: string | null
          premium_price?: number
          premium_price_monthly?: number | null
          silver_week_price?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      payout_requests: {
        Row: {
          admin_notes: string | null
          amount: number
          created_at: string | null
          id: string
          processed_at: string | null
          processed_by: string | null
          promo_code_id: string
          status: string | null
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          admin_notes?: string | null
          amount: number
          created_at?: string | null
          id?: string
          processed_at?: string | null
          processed_by?: string | null
          promo_code_id: string
          status?: string | null
          updated_at?: string | null
        }
        Update: {
          admin_notes?: string | null
          amount?: number
          created_at?: string | null
          id?: string
          processed_at?: string | null
          processed_by?: string | null
          promo_code_id?: string
          status?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "payout_requests_promo_code_id_fkey"
            columns: ["promo_code_id"]
            isOneToOne: false
            referencedRelation: "promo_codes"
            referencedColumns: ["id"]
          },
        ]
      }
      paystack_authorizations: {
        Row: {
          authorization_code: string
          bank: string | null
          brand: string | null
          card_type: string | null
          channel: string | null
          created_at: string
          default_amount: number
          default_currency: string
          email: string | null
          exp_month: number | null
          exp_year: number | null
          id: string
          last4: string | null
          reusable: boolean | null
          signature: string | null
          status: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          authorization_code: string
          bank?: string | null
          brand?: string | null
          card_type?: string | null
          channel?: string | null
          created_at?: string
          default_amount: number
          default_currency: string
          email?: string | null
          exp_month?: number | null
          exp_year?: number | null
          id?: string
          last4?: string | null
          reusable?: boolean | null
          signature?: string | null
          status?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          authorization_code?: string
          bank?: string | null
          brand?: string | null
          card_type?: string | null
          channel?: string | null
          created_at?: string
          default_amount?: number
          default_currency?: string
          email?: string | null
          exp_month?: number | null
          exp_year?: number | null
          id?: string
          last4?: string | null
          reusable?: boolean | null
          signature?: string | null
          status?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "paystack_authorizations_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      paystack_charge_attempts: {
        Row: {
          amount: number
          created_at: string
          currency: string
          gateway_response: string | null
          id: string
          paystack_response: Json | null
          reference: string
          status: string
          subscription_id: string | null
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string
          currency: string
          gateway_response?: string | null
          id?: string
          paystack_response?: Json | null
          reference: string
          status?: string
          subscription_id?: string | null
          updated_at?: string
          user_id: string
        }
        Update: {
          amount?: number
          created_at?: string
          currency?: string
          gateway_response?: string | null
          id?: string
          paystack_response?: Json | null
          reference?: string
          status?: string
          subscription_id?: string | null
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "paystack_charge_attempts_subscription_id_fkey"
            columns: ["subscription_id"]
            isOneToOne: false
            referencedRelation: "user_subscriptions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "paystack_charge_attempts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      pending_welcome_notifications: {
        Row: {
          created_at: string
          id: string
          send_at: string
          sent: boolean
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          send_at: string
          sent?: boolean
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          send_at?: string
          sent?: boolean
          user_id?: string
        }
        Relationships: []
      }
      premium_users_history: {
        Row: {
          created_at: string
          first_premium_at: string
          id: string
          last_premium_at: string
          total_subscription_count: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          first_premium_at?: string
          id?: string
          last_premium_at?: string
          total_subscription_count?: number
          user_id: string
        }
        Update: {
          created_at?: string
          first_premium_at?: string
          id?: string
          last_premium_at?: string
          total_subscription_count?: number
          user_id?: string
        }
        Relationships: []
      }
      profile_boosts: {
        Row: {
          created_at: string
          end_push_at: string | null
          end_push_result: string | null
          ends_at: string
          id: string
          kind: string
          start_push_at: string | null
          started_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          end_push_at?: string | null
          end_push_result?: string | null
          ends_at: string
          id?: string
          kind: string
          start_push_at?: string | null
          started_at?: string
          user_id: string
        }
        Update: {
          created_at?: string
          end_push_at?: string | null
          end_push_result?: string | null
          ends_at?: string
          id?: string
          kind?: string
          start_push_at?: string | null
          started_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "profile_boosts_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      profile_exposure: {
        Row: {
          profile_id: string
          refreshed_at: string
          swipes_30d: number
        }
        ComputedFields: never
        Insert: {
          profile_id: string
          refreshed_at?: string
          swipes_30d?: number
        }
        Update: {
          profile_id?: string
          refreshed_at?: string
          swipes_30d?: number
        }
        Relationships: []
      }
      profile_location_backfill_log: {
        Row: {
          created_at: string
          id: number
          method: string
          new_country: string | null
          new_country_code: string | null
          new_latitude: number | null
          new_longitude: number | null
          old_country: string | null
          old_country_code: string | null
          old_latitude: number | null
          old_longitude: number | null
          profile_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: number
          method: string
          new_country?: string | null
          new_country_code?: string | null
          new_latitude?: number | null
          new_longitude?: number | null
          old_country?: string | null
          old_country_code?: string | null
          old_latitude?: number | null
          old_longitude?: number | null
          profile_id: string
        }
        Update: {
          created_at?: string
          id?: number
          method?: string
          new_country?: string | null
          new_country_code?: string | null
          new_latitude?: number | null
          new_longitude?: number | null
          old_country?: string | null
          old_country_code?: string | null
          old_latitude?: number | null
          old_longitude?: number | null
          profile_id?: string
        }
        Relationships: []
      }
      profile_views: {
        Row: {
          created_at: string
          id: number
          pushed_at: string | null
          source: string
          viewed_id: string
          viewer_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: never
          pushed_at?: string | null
          source: string
          viewed_id: string
          viewer_id: string
        }
        Update: {
          created_at?: string
          id?: never
          pushed_at?: string | null
          source?: string
          viewed_id?: string
          viewer_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "profile_views_viewed_id_fkey"
            columns: ["viewed_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "profile_views_viewer_id_fkey"
            columns: ["viewer_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      profiles: {
        Row: {
          account_status: string | null
          active_session_count: number
          adinkra_symbols: string[] | null
          badge_count: number
          bio: string | null
          city: string | null
          communication_style: string[] | null
          country: string
          country_code: string | null
          created_at: string | null
          current_streak: number
          date_of_birth: string
          distance_preference: number | null
          drinking: string | null
          education_level: string | null
          email: string
          exercise_level: string | null
          face_descriptor: string | null
          family_plans: string | null
          favorites: NonNullable<Json>
          feed_random_weight: number
          first_name: string
          free_tonight: string | null
          fun_fact: string | null
          gender: string | null
          has_rated_app: boolean
          height_cm: number | null
          id: string
          industry: string | null
          interests: string[] | null
          introvert_extrovert: number | null
          is_admin: boolean | null
          is_archived: boolean | null
          is_custom_city: boolean | null
          is_verified: boolean
          languages: string[] | null
          last_app_open_at: string | null
          last_game_notification_sent_week: string | null
          last_googled: string | null
          last_login_at: string | null
          last_name: string
          last_recommendation_sent_at: string | null
          last_recommendation_sent_date: string | null
          last_recommended_profile_id: string | null
          last_reengagement_sent_at: string | null
          last_similar_sent_date: string | null
          last_streak_date: string | null
          last_streak_reminder_sent_date: string | null
          latitude: number | null
          like_me_cooldown_until: string | null
          login_count: number | null
          longest_streak: number
          longitude: number | null
          love_style: string[] | null
          max_age: number | null
          max_distance: number | null
          messy_organized: number | null
          min_age: number | null
          notification_permission: string | null
          notification_permission_updated_at: string | null
          notification_prefs: NonNullable<Json>
          occupation: string | null
          perfect_first_date: string | null
          pets: string[] | null
          preference: string
          preferred_language: string | null
          profile_completion: number
          promo_code_used: string | null
          rated_app_at: string | null
          recommendation_sends_today: number
          relationship_intent: string | null
          sleeping_schedule: string | null
          smart_suggestions_enabled: boolean
          smoking: string | null
          social_media: string | null
          spontaneous_planner: number | null
          terms_accepted: boolean | null
          terms_accepted_at: string | null
          timezone: string | null
          total_swipe_count: number
          unlocked_countries: string[] | null
          updated_at: string | null
          visibility_boost_multiplier: number | null
          visibility_boost_until: string | null
          zip_code: string | null
          is_circle_verified_profile: boolean | null
        }
        ComputedFields: "is_circle_verified_profile"
        Insert: {
          account_status?: string | null
          active_session_count?: number
          adinkra_symbols?: string[] | null
          badge_count?: number
          bio?: string | null
          city?: string | null
          communication_style?: string[] | null
          country: string
          country_code?: string | null
          created_at?: string | null
          current_streak?: number
          date_of_birth: string
          distance_preference?: number | null
          drinking?: string | null
          education_level?: string | null
          email: string
          exercise_level?: string | null
          face_descriptor?: string | null
          family_plans?: string | null
          favorites?: NonNullable<Json>
          feed_random_weight?: number
          first_name: string
          free_tonight?: string | null
          fun_fact?: string | null
          gender?: string | null
          has_rated_app?: boolean
          height_cm?: number | null
          id: string
          industry?: string | null
          interests?: string[] | null
          introvert_extrovert?: number | null
          is_admin?: boolean | null
          is_archived?: boolean | null
          is_custom_city?: boolean | null
          is_verified?: boolean
          languages?: string[] | null
          last_app_open_at?: string | null
          last_game_notification_sent_week?: string | null
          last_googled?: string | null
          last_login_at?: string | null
          last_name: string
          last_recommendation_sent_at?: string | null
          last_recommendation_sent_date?: string | null
          last_recommended_profile_id?: string | null
          last_reengagement_sent_at?: string | null
          last_similar_sent_date?: string | null
          last_streak_date?: string | null
          last_streak_reminder_sent_date?: string | null
          latitude?: number | null
          like_me_cooldown_until?: string | null
          login_count?: number | null
          longest_streak?: number
          longitude?: number | null
          love_style?: string[] | null
          max_age?: number | null
          max_distance?: number | null
          messy_organized?: number | null
          min_age?: number | null
          notification_permission?: string | null
          notification_permission_updated_at?: string | null
          notification_prefs?: NonNullable<Json>
          occupation?: string | null
          perfect_first_date?: string | null
          pets?: string[] | null
          preference: string
          preferred_language?: string | null
          profile_completion?: number
          promo_code_used?: string | null
          rated_app_at?: string | null
          recommendation_sends_today?: number
          relationship_intent?: string | null
          sleeping_schedule?: string | null
          smart_suggestions_enabled?: boolean
          smoking?: string | null
          social_media?: string | null
          spontaneous_planner?: number | null
          terms_accepted?: boolean | null
          terms_accepted_at?: string | null
          timezone?: string | null
          total_swipe_count?: number
          unlocked_countries?: string[] | null
          updated_at?: string | null
          visibility_boost_multiplier?: number | null
          visibility_boost_until?: string | null
          zip_code?: string | null
        }
        Update: {
          account_status?: string | null
          active_session_count?: number
          adinkra_symbols?: string[] | null
          badge_count?: number
          bio?: string | null
          city?: string | null
          communication_style?: string[] | null
          country?: string
          country_code?: string | null
          created_at?: string | null
          current_streak?: number
          date_of_birth?: string
          distance_preference?: number | null
          drinking?: string | null
          education_level?: string | null
          email?: string
          exercise_level?: string | null
          face_descriptor?: string | null
          family_plans?: string | null
          favorites?: NonNullable<Json>
          feed_random_weight?: number
          first_name?: string
          free_tonight?: string | null
          fun_fact?: string | null
          gender?: string | null
          has_rated_app?: boolean
          height_cm?: number | null
          id?: string
          industry?: string | null
          interests?: string[] | null
          introvert_extrovert?: number | null
          is_admin?: boolean | null
          is_archived?: boolean | null
          is_custom_city?: boolean | null
          is_verified?: boolean
          languages?: string[] | null
          last_app_open_at?: string | null
          last_game_notification_sent_week?: string | null
          last_googled?: string | null
          last_login_at?: string | null
          last_name?: string
          last_recommendation_sent_at?: string | null
          last_recommendation_sent_date?: string | null
          last_recommended_profile_id?: string | null
          last_reengagement_sent_at?: string | null
          last_similar_sent_date?: string | null
          last_streak_date?: string | null
          last_streak_reminder_sent_date?: string | null
          latitude?: number | null
          like_me_cooldown_until?: string | null
          login_count?: number | null
          longest_streak?: number
          longitude?: number | null
          love_style?: string[] | null
          max_age?: number | null
          max_distance?: number | null
          messy_organized?: number | null
          min_age?: number | null
          notification_permission?: string | null
          notification_permission_updated_at?: string | null
          notification_prefs?: NonNullable<Json>
          occupation?: string | null
          perfect_first_date?: string | null
          pets?: string[] | null
          preference?: string
          preferred_language?: string | null
          profile_completion?: number
          promo_code_used?: string | null
          rated_app_at?: string | null
          recommendation_sends_today?: number
          relationship_intent?: string | null
          sleeping_schedule?: string | null
          smart_suggestions_enabled?: boolean
          smoking?: string | null
          social_media?: string | null
          spontaneous_planner?: number | null
          terms_accepted?: boolean | null
          terms_accepted_at?: string | null
          timezone?: string | null
          total_swipe_count?: number
          unlocked_countries?: string[] | null
          updated_at?: string | null
          visibility_boost_multiplier?: number | null
          visibility_boost_until?: string | null
          zip_code?: string | null
        }
        Relationships: []
      }
      promo_codes: {
        Row: {
          code: string
          commission_duration: number | null
          commission_enabled: boolean
          created_at: string
          created_by: string | null
          deleted_at: string | null
          email: string | null
          id: string
          is_active: boolean
          owner_name: string
          password_hash: string | null
          percentage_cut: number
          show_demographics_enabled: boolean
          show_leads_enabled: boolean
          show_subscribers_enabled: boolean
          status: string | null
          terms_accepted_at: string | null
          total_commission_earned: number | null
          total_paid_subscribers: number | null
          total_signups: number | null
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          code: string
          commission_duration?: number | null
          commission_enabled?: boolean
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          email?: string | null
          id?: string
          is_active?: boolean
          owner_name: string
          password_hash?: string | null
          percentage_cut?: number
          show_demographics_enabled?: boolean
          show_leads_enabled?: boolean
          show_subscribers_enabled?: boolean
          status?: string | null
          terms_accepted_at?: string | null
          total_commission_earned?: number | null
          total_paid_subscribers?: number | null
          total_signups?: number | null
          updated_at?: string
        }
        Update: {
          code?: string
          commission_duration?: number | null
          commission_enabled?: boolean
          created_at?: string
          created_by?: string | null
          deleted_at?: string | null
          email?: string | null
          id?: string
          is_active?: boolean
          owner_name?: string
          password_hash?: string | null
          percentage_cut?: number
          show_demographics_enabled?: boolean
          show_leads_enabled?: boolean
          show_subscribers_enabled?: boolean
          status?: string | null
          terms_accepted_at?: string | null
          total_commission_earned?: number | null
          total_paid_subscribers?: number | null
          total_signups?: number | null
          updated_at?: string
        }
        Relationships: []
      }
      push_copy_variants: {
        Row: {
          active: boolean
          body: string
          created_at: string
          id: number
          kind: string
          title: string
        }
        ComputedFields: never
        Insert: {
          active?: boolean
          body?: string
          created_at?: string
          id?: never
          kind: string
          title: string
        }
        Update: {
          active?: boolean
          body?: string
          created_at?: string
          id?: never
          kind?: string
          title?: string
        }
        Relationships: []
      }
      push_day_plans: {
        Row: {
          checked_at: string | null
          created_at: string
          local_date: string
          planned: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          checked_at?: string | null
          created_at?: string
          local_date: string
          planned?: number
          user_id: string
        }
        Update: {
          checked_at?: string | null
          created_at?: string
          local_date?: string
          planned?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "push_day_plans_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      push_delivery_log: {
        Row: {
          category: string
          created_at: string
          decision: string
          dedupe_key: string | null
          id: number
          kind: string
          notification_id: string | null
          reason: string | null
          tier: string | null
          tokens_attempted: number
          tokens_ok: number
          tokens_removed: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          category: string
          created_at?: string
          decision: string
          dedupe_key?: string | null
          id?: number
          kind: string
          notification_id?: string | null
          reason?: string | null
          tier?: string | null
          tokens_attempted?: number
          tokens_ok?: number
          tokens_removed?: number
          user_id: string
        }
        Update: {
          category?: string
          created_at?: string
          decision?: string
          dedupe_key?: string | null
          id?: number
          kind?: string
          notification_id?: string | null
          reason?: string | null
          tier?: string | null
          tokens_attempted?: number
          tokens_ok?: number
          tokens_removed?: number
          user_id?: string
        }
        Relationships: []
      }
      push_tokens: {
        Row: {
          created_at: string | null
          id: string
          last_seen_at: string | null
          platform: string
          token: string
          updated_at: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          id?: string
          last_seen_at?: string | null
          platform?: string
          token: string
          updated_at?: string | null
          user_id: string
        }
        Update: {
          created_at?: string | null
          id?: string
          last_seen_at?: string | null
          platform?: string
          token?: string
          updated_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "push_tokens_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      recommendation_picks: {
        Row: {
          created_at: string
          details: NonNullable<Json>
          evening_profile_id: string | null
          in_range_ids: string[]
          midday_profile_id: string | null
          out_of_range_id: string | null
          out_of_range_reason: string | null
          pick_date: string
          profile_ids: string[]
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          details?: NonNullable<Json>
          evening_profile_id?: string | null
          in_range_ids?: string[]
          midday_profile_id?: string | null
          out_of_range_id?: string | null
          out_of_range_reason?: string | null
          pick_date: string
          profile_ids?: string[]
          user_id: string
        }
        Update: {
          created_at?: string
          details?: NonNullable<Json>
          evening_profile_id?: string | null
          in_range_ids?: string[]
          midday_profile_id?: string | null
          out_of_range_id?: string | null
          out_of_range_reason?: string | null
          pick_date?: string
          profile_ids?: string[]
          user_id?: string
        }
        Relationships: []
      }
      redirects: {
        Row: {
          android_url: string | null
          clicks: number | null
          created_at: string | null
          created_by: string | null
          id: string
          ios_url: string | null
          last_clicked_at: string | null
          updated_at: string | null
          web_url: string
        }
        ComputedFields: never
        Insert: {
          android_url?: string | null
          clicks?: number | null
          created_at?: string | null
          created_by?: string | null
          id: string
          ios_url?: string | null
          last_clicked_at?: string | null
          updated_at?: string | null
          web_url: string
        }
        Update: {
          android_url?: string | null
          clicks?: number | null
          created_at?: string | null
          created_by?: string | null
          id?: string
          ios_url?: string | null
          last_clicked_at?: string | null
          updated_at?: string | null
          web_url?: string
        }
        Relationships: []
      }
      referrals: {
        Row: {
          created_at: string | null
          id: string
          promo_code_id: string
          user_deleted_at: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          id?: string
          promo_code_id: string
          user_deleted_at?: string | null
          user_id?: string | null
        }
        Update: {
          created_at?: string | null
          id?: string
          promo_code_id?: string
          user_deleted_at?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "referrals_promo_code_id_fkey"
            columns: ["promo_code_id"]
            isOneToOne: false
            referencedRelation: "promo_codes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "referrals_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      reported_chats: {
        Row: {
          admin_id: string | null
          admin_notes: string | null
          chat_id: string
          created_at: string | null
          description: string | null
          id: string
          reason: string | null
          reported_user_id: string | null
          reporter_id: string | null
          resolved_at: string | null
          status: string | null
        }
        ComputedFields: never
        Insert: {
          admin_id?: string | null
          admin_notes?: string | null
          chat_id: string
          created_at?: string | null
          description?: string | null
          id?: string
          reason?: string | null
          reported_user_id?: string | null
          reporter_id?: string | null
          resolved_at?: string | null
          status?: string | null
        }
        Update: {
          admin_id?: string | null
          admin_notes?: string | null
          chat_id?: string
          created_at?: string | null
          description?: string | null
          id?: string
          reason?: string | null
          reported_user_id?: string | null
          reporter_id?: string | null
          resolved_at?: string | null
          status?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "reported_chats_admin_id_fkey"
            columns: ["admin_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reported_chats_reported_user_id_fkey"
            columns: ["reported_user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reported_chats_reporter_id_fkey"
            columns: ["reporter_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      reported_images: {
        Row: {
          admin_notes: string | null
          created_at: string
          id: string
          image_url: string
          reason: string | null
          reported_at: string
          reported_user_id: string
          reporter_id: string
          reviewed_at: string | null
          reviewed_by: string | null
          status: string
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          admin_notes?: string | null
          created_at?: string
          id?: string
          image_url: string
          reason?: string | null
          reported_at?: string
          reported_user_id: string
          reporter_id: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          updated_at?: string
        }
        Update: {
          admin_notes?: string | null
          created_at?: string
          id?: string
          image_url?: string
          reason?: string | null
          reported_at?: string
          reported_user_id?: string
          reporter_id?: string
          reviewed_at?: string | null
          reviewed_by?: string | null
          status?: string
          updated_at?: string
        }
        Relationships: []
      }
      scheduled_broadcast_deliveries: {
        Row: {
          created_at: string
          local_date: string
          schedule_id: string
          send_at: string
          send_time: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          local_date: string
          schedule_id: string
          send_at: string
          send_time?: string
          user_id: string
        }
        Update: {
          created_at?: string
          local_date?: string
          schedule_id?: string
          send_at?: string
          send_time?: string
          user_id?: string
        }
        Relationships: []
      }
      scheduled_broadcast_history: {
        Row: {
          error_message: string | null
          failed_sends: number | null
          id: string
          scheduled_broadcast_id: string
          sent_at: string | null
          successful_sends: number | null
          total_recipients: number | null
        }
        ComputedFields: never
        Insert: {
          error_message?: string | null
          failed_sends?: number | null
          id?: string
          scheduled_broadcast_id: string
          sent_at?: string | null
          successful_sends?: number | null
          total_recipients?: number | null
        }
        Update: {
          error_message?: string | null
          failed_sends?: number | null
          id?: string
          scheduled_broadcast_id?: string
          sent_at?: string | null
          successful_sends?: number | null
          total_recipients?: number | null
        }
        Relationships: [
          {
            foreignKeyName: "scheduled_broadcast_history_scheduled_broadcast_id_fkey"
            columns: ["scheduled_broadcast_id"]
            isOneToOne: false
            referencedRelation: "scheduled_broadcasts"
            referencedColumns: ["id"]
          },
        ]
      }
      scheduled_broadcasts: {
        Row: {
          activity: string
          admin_id: string
          audience: string
          channel: string
          created_at: string | null
          email_fallback: boolean
          ends_at: string | null
          every_n_days: number | null
          id: string
          include_new_members: boolean
          interval_minutes: number | null
          is_active: boolean | null
          last_sent_at: string | null
          message: string
          next_send_at: string | null
          recipient_emails: string[] | null
          repeat_type: string
          rotation_windows: string[] | null
          save_to_inbox: boolean
          send_times: string[] | null
          send_window_minutes: number
          smart_quiet: boolean
          specific_day: string | null
          specific_days: string[] | null
          starts_at: string | null
          tap_action: string | null
          target_countries: string[] | null
          time_to_send: string
          title: string
          total_sends: number | null
          updated_at: string | null
        }
        ComputedFields: never
        Insert: {
          activity?: string
          admin_id: string
          audience?: string
          channel?: string
          created_at?: string | null
          email_fallback?: boolean
          ends_at?: string | null
          every_n_days?: number | null
          id?: string
          include_new_members?: boolean
          interval_minutes?: number | null
          is_active?: boolean | null
          last_sent_at?: string | null
          message: string
          next_send_at?: string | null
          recipient_emails?: string[] | null
          repeat_type: string
          rotation_windows?: string[] | null
          save_to_inbox?: boolean
          send_times?: string[] | null
          send_window_minutes?: number
          smart_quiet?: boolean
          specific_day?: string | null
          specific_days?: string[] | null
          starts_at?: string | null
          tap_action?: string | null
          target_countries?: string[] | null
          time_to_send: string
          title: string
          total_sends?: number | null
          updated_at?: string | null
        }
        Update: {
          activity?: string
          admin_id?: string
          audience?: string
          channel?: string
          created_at?: string | null
          email_fallback?: boolean
          ends_at?: string | null
          every_n_days?: number | null
          id?: string
          include_new_members?: boolean
          interval_minutes?: number | null
          is_active?: boolean | null
          last_sent_at?: string | null
          message?: string
          next_send_at?: string | null
          recipient_emails?: string[] | null
          repeat_type?: string
          rotation_windows?: string[] | null
          save_to_inbox?: boolean
          send_times?: string[] | null
          send_window_minutes?: number
          smart_quiet?: boolean
          specific_day?: string | null
          specific_days?: string[] | null
          starts_at?: string | null
          tap_action?: string | null
          target_countries?: string[] | null
          time_to_send?: string
          title?: string
          total_sends?: number | null
          updated_at?: string | null
        }
        Relationships: []
      }
      smart_suggestions: {
        Row: {
          created_at: string
          id: string
          opened_at: string | null
          profile_id: string
          reason: string | null
          sent_premium: boolean
          tease: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: string
          opened_at?: string | null
          profile_id: string
          reason?: string | null
          sent_premium?: boolean
          tease?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          opened_at?: string | null
          profile_id?: string
          reason?: string | null
          sent_premium?: boolean
          tease?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "smart_suggestions_profile_id_fkey"
            columns: ["profile_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "smart_suggestions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      streak_rewards: {
        Row: {
          announced_at: string | null
          credits: number
          granted_at: string
          id: string
          milestone: number
          streak_start: string
          used: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          announced_at?: string | null
          credits: number
          granted_at?: string
          id?: string
          milestone: number
          streak_start: string
          used?: number
          user_id: string
        }
        Update: {
          announced_at?: string | null
          credits?: number
          granted_at?: string
          id?: string
          milestone?: number
          streak_start?: string
          used?: number
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "streak_rewards_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      subscription_payments: {
        Row: {
          amount: number
          created_at: string | null
          currency: string | null
          id: string
          payment_method: string | null
          promo_code_id: string | null
          subscription_id: string | null
          transaction_id: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          amount: number
          created_at?: string | null
          currency?: string | null
          id?: string
          payment_method?: string | null
          promo_code_id?: string | null
          subscription_id?: string | null
          transaction_id?: string | null
          user_id: string
        }
        Update: {
          amount?: number
          created_at?: string | null
          currency?: string | null
          id?: string
          payment_method?: string | null
          promo_code_id?: string | null
          subscription_id?: string | null
          transaction_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "subscription_payments_promo_code_id_fkey"
            columns: ["promo_code_id"]
            isOneToOne: false
            referencedRelation: "promo_codes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscription_payments_subscription_id_fkey"
            columns: ["subscription_id"]
            isOneToOne: false
            referencedRelation: "user_subscriptions"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "subscription_payments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      subscription_plans: {
        Row: {
          created_at: string
          currency: string
          features: Json | null
          id: string
          name: string
          price: number
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          currency?: string
          features?: Json | null
          id?: string
          name: string
          price: number
        }
        Update: {
          created_at?: string
          currency?: string
          features?: Json | null
          id?: string
          name?: string
          price?: number
        }
        Relationships: []
      }
      user_images: {
        Row: {
          caption: string | null
          confidence_score: number | null
          created_at: string | null
          face_similarity: number | null
          flagged_content: string[] | null
          id: string
          image_order: number
          image_url: string
          is_approved: boolean | null
          label: string | null
          moderated_at: string | null
          moderated_by: string | null
          moderation_labels: Json | null
          moderation_notes: string | null
          moderation_reason: string | null
          moderation_status: string | null
          user_id: string
        }
        ComputedFields: never
        Insert: {
          caption?: string | null
          confidence_score?: number | null
          created_at?: string | null
          face_similarity?: number | null
          flagged_content?: string[] | null
          id?: string
          image_order: number
          image_url: string
          is_approved?: boolean | null
          label?: string | null
          moderated_at?: string | null
          moderated_by?: string | null
          moderation_labels?: Json | null
          moderation_notes?: string | null
          moderation_reason?: string | null
          moderation_status?: string | null
          user_id: string
        }
        Update: {
          caption?: string | null
          confidence_score?: number | null
          created_at?: string | null
          face_similarity?: number | null
          flagged_content?: string[] | null
          id?: string
          image_order?: number
          image_url?: string
          is_approved?: boolean | null
          label?: string | null
          moderated_at?: string | null
          moderated_by?: string | null
          moderation_labels?: Json | null
          moderation_notes?: string | null
          moderation_reason?: string | null
          moderation_status?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "fk_moderated_by"
            columns: ["moderated_by"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_images_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_referral_deductions: {
        Row: {
          created_at: string | null
          deductions_used: number | null
          id: string
          promo_code_id: string
          updated_at: string | null
          user_id: string | null
        }
        ComputedFields: never
        Insert: {
          created_at?: string | null
          deductions_used?: number | null
          id?: string
          promo_code_id: string
          updated_at?: string | null
          user_id?: string | null
        }
        Update: {
          created_at?: string | null
          deductions_used?: number | null
          id?: string
          promo_code_id?: string
          updated_at?: string | null
          user_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "user_referral_deductions_promo_code_id_fkey"
            columns: ["promo_code_id"]
            isOneToOne: false
            referencedRelation: "promo_codes"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "user_referral_deductions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_stats_history: {
        Row: {
          id: string
          stat_type: string
          stat_value: number
          updated_at: string
        }
        ComputedFields: never
        Insert: {
          id?: string
          stat_type: string
          stat_value?: number
          updated_at?: string
        }
        Update: {
          id?: string
          stat_type?: string
          stat_value?: number
          updated_at?: string
        }
        Relationships: []
      }
      user_subscriptions: {
        Row: {
          auto_renew: boolean | null
          billing_period: string
          country: string | null
          created_at: string
          expires_at: string | null
          flutterwave_transaction_id: string | null
          id: string
          is_trial: boolean
          latest_receipt_data: string | null
          legacy_unlimited: boolean
          next_billing_date: string | null
          original_transaction_id: string | null
          payment_attempts: number | null
          payment_method: string | null
          plan_name: string
          provider_transaction_id: string | null
          starts_at: string
          status: string
          tier: string
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          auto_renew?: boolean | null
          billing_period?: string
          country?: string | null
          created_at?: string
          expires_at?: string | null
          flutterwave_transaction_id?: string | null
          id?: string
          is_trial?: boolean
          latest_receipt_data?: string | null
          legacy_unlimited?: boolean
          next_billing_date?: string | null
          original_transaction_id?: string | null
          payment_attempts?: number | null
          payment_method?: string | null
          plan_name: string
          provider_transaction_id?: string | null
          starts_at?: string
          status?: string
          tier?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          auto_renew?: boolean | null
          billing_period?: string
          country?: string | null
          created_at?: string
          expires_at?: string | null
          flutterwave_transaction_id?: string | null
          id?: string
          is_trial?: boolean
          latest_receipt_data?: string | null
          legacy_unlimited?: boolean
          next_billing_date?: string | null
          original_transaction_id?: string | null
          payment_attempts?: number | null
          payment_method?: string | null
          plan_name?: string
          provider_transaction_id?: string | null
          starts_at?: string
          status?: string
          tier?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_subscriptions_plan_name_fkey"
            columns: ["plan_name"]
            isOneToOne: false
            referencedRelation: "subscription_plans"
            referencedColumns: ["name"]
          },
          {
            foreignKeyName: "user_subscriptions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      user_usage: {
        Row: {
          circle_likes_used: number
          created_at: string
          date: string
          id: string
          likes_precounted: number
          reverse_dislikes_used: number
          swipes_used: number
          updated_at: string
          user_id: string
        }
        ComputedFields: never
        Insert: {
          circle_likes_used?: number
          created_at?: string
          date?: string
          id?: string
          likes_precounted?: number
          reverse_dislikes_used?: number
          swipes_used?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          circle_likes_used?: number
          created_at?: string
          date?: string
          id?: string
          likes_precounted?: number
          reverse_dislikes_used?: number
          swipes_used?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_usage_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "profiles"
            referencedColumns: ["id"]
          },
        ]
      }
      web_ratings: {
        Row: {
          created_at: string
          id: number
          platform: string
          rating_value: number
          user_id: string
        }
        ComputedFields: never
        Insert: {
          created_at?: string
          id?: never
          platform?: string
          rating_value: number
          user_id: string
        }
        Update: {
          created_at?: string
          id?: never
          platform?: string
          rating_value?: number
          user_id?: string
        }
        Relationships: []
      }
      world_places: {
        Row: {
          admin1: string | null
          country_code: string
          id: number
          latitude: number
          longitude: number
          name: string
          population: number
          rank: number
          search_key: string
        }
        ComputedFields: never
        Insert: {
          admin1?: string | null
          country_code: string
          id: number
          latitude: number
          longitude: number
          name: string
          population?: number
          rank?: number
          search_key: string
        }
        Update: {
          admin1?: string | null
          country_code?: string
          id?: number
          latitude?: number
          longitude?: number
          name?: string
          population?: number
          rank?: number
          search_key?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      _is_premium_now: { Args: { p_user: string }; Returns: boolean }
      _throttle: {
        Args: { p_key: string; p_max?: number; p_window?: string }
        Returns: undefined
      }
      accept_influencer_terms: {
        Args: { p_code: string; p_password: string }
        Returns: Json
      }
      activate_boost: { Args: Record<PropertyKey, never>; Returns: Json }
      add_rotation_push: {
        Args: {
          p_follow_up: boolean
          p_local_date: string
          p_message_id: string
          p_must_send: boolean
          p_send_at: string
          p_user_id: string
        }
        Returns: string
      }
      admin_boost_profiles: {
        Args: { p_days?: number; p_user_ids: string[] }
        Returns: number
      }
      admin_boost_unseen_now: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      admin_cancel_premium_subscription: {
        Args: { target_user_id: string }
        Returns: boolean
      }
      admin_clear_boosts: { Args: { p_user_ids: string[] }; Returns: number }
      admin_country_counts: {
        Args: Record<PropertyKey, never>
        Returns: {
          country: string
          users: number
        }[]
      }
      admin_create_match: {
        Args: { p_user1_id: string; p_user2_id: string }
        Returns: Json
      }
      admin_force_expire_subscriptions: {
        Args: Record<PropertyKey, never>
        Returns: {
          expired_count: number
          message: string
        }[]
      }
      admin_get_current_premium_users_count: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      admin_get_influencer_full_stats: {
        Args: { p_promo_code_id: string }
        Returns: Json
      }
      admin_get_premium_status_for_users: {
        Args: { target_user_ids: string[] }
        Returns: {
          is_premium: boolean
          user_id: string
        }[]
      }
      admin_get_promo_setup_link: {
        Args: { p_promo_code_id: string }
        Returns: Json
      }
      admin_get_user_premium_status: {
        Args: { target_user_id: string }
        Returns: {
          expires_at: string
          is_premium: boolean
          plan_name: string
          status: string
        }[]
      }
      admin_health_snapshot: { Args: Record<PropertyKey, never>; Returns: Json }
      admin_match_suggestions: { Args: { p_limit?: number }; Returns: Json }
      admin_search_users_page: {
        Args: {
          p_activity?: string
          p_archive?: string
          p_boost?: string
          p_completion?: string
          p_country?: string
          p_gender?: string
          p_limit?: number
          p_offset?: number
          p_photos?: string
          p_preference?: string
          p_premium?: string
          p_relationship_intent?: string
          p_search?: string
          p_seen?: string
          p_sort?: string
          p_status?: string
        }
        Returns: {
          account_status: string
          active_session_count: number
          boost_until: string
          city: string
          country: string
          created_at: string
          date_of_birth: string
          email: string
          first_name: string
          gender: string
          id: string
          is_admin: boolean
          is_archived: boolean
          is_premium: boolean
          last_login_at: string
          last_name: string
          likes_received: number
          login_count: number
          passes_received: number
          photo_count: number
          preference: string
          profile_completion: number
          relationship_intent: string
          total_count: number
        }[]
      }
      admin_set_influencer_password: {
        Args: { p_new_password: string; p_promo_code_id: string }
        Returns: Json
      }
      admin_set_premium_subscription: {
        Args: { months_count: number; target_user_id: string }
        Returns: boolean
      }
      admin_update_account_status: {
        Args: { new_status: string; target_user_id: string }
        Returns: undefined
      }
      admin_user_activity: { Args: { p_user_id: string }; Returns: Json }
      admin_users_without_photos: {
        Args: { p_limit?: number; p_offset?: number; p_search?: string }
        Returns: {
          account_status: string
          country: string
          created_at: string
          email: string
          first_name: string
          id: string
          is_archived: boolean
          last_name: string
          last_seen: string
          reason: string
          removed_count: number
          total_count: number
        }[]
      }
      approve_image: {
        Args: { admin_notes?: string; image_id: string }
        Returns: boolean
      }
      archived_recent_window: {
        Args: Record<PropertyKey, never>
        Returns: string
      }
      auto_archive_inactive_users: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      boost_next_free_at: {
        Args: { p_now?: string; p_user: string }
        Returns: string
      }
      boost_nudge_copy: {
        Args: { p_minutes: number; p_variant: number }
        Returns: {
          body: string
          title: string
        }[]
      }
      boost_push: {
        Args: {
          p_body: string
          p_category: string
          p_data: Json
          p_dedupe: string
          p_kind: string
          p_title: string
          p_user: string
        }
        Returns: undefined
      }
      boost_settings: { Args: Record<PropertyKey, never>; Returns: Json }
      boost_unseen_profiles: { Args: { p_days?: number }; Returns: number }
      broadcast_tap_action: { Args: { p_campaign_id: string }; Returns: string }
      build_profile_push_body: {
        Args: {
          p_age: number
          p_city: string
          p_first_name: string
          p_trait: string
        }
        Returns: string
      }
      bump_admin_stat: {
        Args: { p_delta: number; p_metric: string }
        Returns: undefined
      }
      calculate_distance: {
        Args: { lat1: number; lat2: number; lon1: number; lon2: number }
        Returns: number
      }
      cancel_stopped_scheduled_sends: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      cancel_user_subscription: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      circle_like_and_usage_batched: {
        Args: {
          liked_id_param: string
          liker_id_param: string
          premium_param?: boolean
        }
        Returns: Json
      }
      circle_up_check_session: {
        Args: { p_user_id: string }
        Returns: {
          matched_user_id: string
          session_id: string
        }[]
      }
      circle_up_find_match: {
        Args: { p_user_id: string }
        Returns: {
          matched_user_id: string
          session_id: string
        }[]
      }
      circle_up_list_candidates: {
        Args: { p_filter?: string; p_user_id: string }
        Returns: {
          candidate_id: string
          distance_km: number
          is_matched: boolean
          scope: string
        }[]
      }
      circle_up_request_session: {
        Args: { p_target_id: string; p_user_id: string }
        Returns: {
          matched_user_id: string
          session_id: string
        }[]
      }
      claim_broadcast_recipients: {
        Args: {
          p_batch_size: number
          p_campaign_id: string
          p_max_retries: number
        }
        Returns: {
          id: string
          retry_count: number
          user_id: string
        }[]
      }
      claim_missed_notifications: {
        Args: {
          p_dry_run?: boolean
          p_email_budget?: number
          p_max_users?: number
          p_only_users?: string[]
        }
        Returns: {
          email: string
          first_name: string
          item_ids: number[]
          like_count: number
          local_hour: number
          match_count: number
          match_sender_ids: string[]
          reason: string
          route: string
          user_id: string
        }[]
      }
      cleanup_incomplete_users: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      clear_abandoned_signup: { Args: { p_email: string }; Returns: boolean }
      clear_face_review: {
        Args: { admin_notes?: string; image_id: string }
        Returns: boolean
      }
      compute_recommendation_picks: {
        Args: { p_day?: string; p_user_id: string }
        Returns: {
          age: number
          distance_km: number
          is_out_of_range: boolean
          out_of_range_reason: string
          profile_id: string
          score: number
          shared_trait: string
          slot: number
        }[]
      }
      consume_streak_credit: { Args: { p_user: string }; Returns: string }
      count_circle_profiles: {
        Args: {
          p_active_only?: boolean
          p_allowed_genders?: string[]
          p_box_degrees?: number
          p_box_lat?: number
          p_box_lon?: number
          p_country_codes?: string[]
          p_dob_earliest?: string
          p_dob_latest?: string
          p_excluded_ids?: string[]
          p_family_plans?: string[]
          p_has_music?: boolean
          p_has_pets?: boolean
          p_has_social_media?: boolean
          p_interest?: string
          p_is_verified?: boolean
          p_relationship_intent?: string
          p_viewer_gender?: string
        }
        Returns: number
      }
      count_circle_verified_profiles:
        | {
            Args: {
              p_allowed_genders: string[]
              p_country_codes: string[]
              p_viewer_gender: string
            }
            Returns: number
          }
        | {
            Args: {
              p_allowed_genders: string[]
              p_country_codes: string[]
              p_excluded_ids?: string[]
              p_lat?: number
              p_lon?: number
              p_radius_degrees?: number
              p_viewer_gender: string
            }
            Returns: number
          }
      create_admin_user: {
        Args: {
          admin_email: string
          admin_name: string
          admin_password: string
        }
        Returns: Json
      }
      create_schedule_send: {
        Args: {
          p_kick: boolean
          p_schedule_id: string
          p_skip_night: boolean
          p_slot: string
        }
        Returns: number
      }
      daily_swipe_cap: { Args: { p_user: string }; Returns: number }
      daily_undo_cap: { Args: { p_user: string }; Returns: number }
      deck_cfg: { Args: { p_key: string }; Returns: Json }
      deck_mode: { Args: Record<PropertyKey, never>; Returns: string }
      delete_match_with_chats: {
        Args: { match_id_param: string }
        Returns: undefined
      }
      delete_my_profile_broadcast_message: {
        Args: { p_recipient_id: string }
        Returns: boolean
      }
      delete_old_messages: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      delete_user_and_data: {
        Args: { user_id_to_delete: string }
        Returns: undefined
      }
      discover_swipe: {
        Args: { kind_param: string; target_param: string }
        Returns: Json
      }
      dissolve_matches: { Args: { match_ids: string[] }; Returns: number }
      due_broadcast_campaigns: {
        Args: { p_limit?: number; p_max_retries?: number }
        Returns: {
          admin_id: string
          email_fallback: boolean
          id: string
          message: string
          notification_type: string
          scheduled_broadcast_id: string
          status: string
          title: string
        }[]
      }
      ensure_recommendation_picks: {
        Args: { p_user_id: string }
        Returns: {
          created_at: string
          details: NonNullable<Json>
          evening_profile_id: string | null
          in_range_ids: string[]
          midday_profile_id: string | null
          out_of_range_id: string | null
          out_of_range_reason: string | null
          pick_date: string
          profile_ids: string[]
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "recommendation_picks"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      entitled_country_codes: { Args: { p_user: string }; Returns: string[] }
      expire_icebreakers: { Args: Record<PropertyKey, never>; Returns: number }
      find_matches_by_location: {
        Args: { max_distance_km?: number; user_id: string }
        Returns: {
          city: string
          country_code: string
          distance_km: number
          profile_id: string
        }[]
      }
      get_active_users_for_date: {
        Args: { target_date: string }
        Returns: number
      }
      get_admin_stats: { Args: Record<PropertyKey, never>; Returns: Json }
      get_all_time_premium_count: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      get_app_stats: { Args: Record<PropertyKey, never>; Returns: Json }
      get_block_counterparts: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      get_boost_wins: {
        Args: { p_since?: string }
        Returns: {
          boost_id: string
          created_at: string
          from_user: string
          kind: string
          match_id: string
        }[]
      }
      get_boosted_profiles_for_me: {
        Args: { p_limit?: number }
        Returns: {
          ends_at: string
          profile_id: string
        }[]
      }
      get_circle_category_profiles:
        | {
            Args: {
              p_allowed_genders: string[]
              p_country_codes: string[]
              p_excluded_ids?: string[]
              p_family_plans?: string[]
              p_has_music?: boolean
              p_has_pets?: boolean
              p_has_social_media?: boolean
              p_interest?: string
              p_is_verified?: boolean
              p_limit?: number
              p_relationship_intent?: string
              p_viewer_gender: string
            }
            Returns: {
              account_status: string | null
              active_session_count: number
              adinkra_symbols: string[] | null
              badge_count: number
              bio: string | null
              city: string | null
              communication_style: string[] | null
              country: string
              country_code: string | null
              created_at: string | null
              current_streak: number
              date_of_birth: string
              distance_preference: number | null
              drinking: string | null
              education_level: string | null
              email: string
              exercise_level: string | null
              face_descriptor: string | null
              family_plans: string | null
              favorites: NonNullable<Json>
              feed_random_weight: number
              first_name: string
              free_tonight: string | null
              fun_fact: string | null
              gender: string | null
              has_rated_app: boolean
              height_cm: number | null
              id: string
              industry: string | null
              interests: string[] | null
              introvert_extrovert: number | null
              is_admin: boolean | null
              is_archived: boolean | null
              is_custom_city: boolean | null
              is_verified: boolean
              languages: string[] | null
              last_app_open_at: string | null
              last_game_notification_sent_week: string | null
              last_googled: string | null
              last_login_at: string | null
              last_name: string
              last_recommendation_sent_at: string | null
              last_recommendation_sent_date: string | null
              last_recommended_profile_id: string | null
              last_reengagement_sent_at: string | null
              last_similar_sent_date: string | null
              last_streak_date: string | null
              last_streak_reminder_sent_date: string | null
              latitude: number | null
              like_me_cooldown_until: string | null
              login_count: number | null
              longest_streak: number
              longitude: number | null
              love_style: string[] | null
              max_age: number | null
              max_distance: number | null
              messy_organized: number | null
              min_age: number | null
              notification_permission: string | null
              notification_permission_updated_at: string | null
              notification_prefs: NonNullable<Json>
              occupation: string | null
              perfect_first_date: string | null
              pets: string[] | null
              preference: string
              preferred_language: string | null
              profile_completion: number
              promo_code_used: string | null
              rated_app_at: string | null
              recommendation_sends_today: number
              relationship_intent: string | null
              sleeping_schedule: string | null
              smart_suggestions_enabled: boolean
              smoking: string | null
              social_media: string | null
              spontaneous_planner: number | null
              terms_accepted: boolean | null
              terms_accepted_at: string | null
              timezone: string | null
              total_swipe_count: number
              unlocked_countries: string[] | null
              updated_at: string | null
              visibility_boost_multiplier: number | null
              visibility_boost_until: string | null
              zip_code: string | null
            }[]
            SetofOptions: {
              from: "*"
              to: "profiles"
              isOneToOne: false
              isSetofReturn: true
            }
          }
        | {
            Args: {
              p_allowed_genders: string[]
              p_archived?: boolean
              p_country_codes: string[]
              p_excluded_ids?: string[]
              p_family_plans?: string[]
              p_has_music?: boolean
              p_has_pets?: boolean
              p_has_social_media?: boolean
              p_interest?: string
              p_is_verified?: boolean
              p_lat?: number
              p_limit?: number
              p_lon?: number
              p_radius_degrees?: number
              p_relationship_intent?: string
              p_viewer_gender: string
            }
            Returns: {
              account_status: string | null
              active_session_count: number
              adinkra_symbols: string[] | null
              badge_count: number
              bio: string | null
              city: string | null
              communication_style: string[] | null
              country: string
              country_code: string | null
              created_at: string | null
              current_streak: number
              date_of_birth: string
              distance_preference: number | null
              drinking: string | null
              education_level: string | null
              email: string
              exercise_level: string | null
              face_descriptor: string | null
              family_plans: string | null
              favorites: NonNullable<Json>
              feed_random_weight: number
              first_name: string
              free_tonight: string | null
              fun_fact: string | null
              gender: string | null
              has_rated_app: boolean
              height_cm: number | null
              id: string
              industry: string | null
              interests: string[] | null
              introvert_extrovert: number | null
              is_admin: boolean | null
              is_archived: boolean | null
              is_custom_city: boolean | null
              is_verified: boolean
              languages: string[] | null
              last_app_open_at: string | null
              last_game_notification_sent_week: string | null
              last_googled: string | null
              last_login_at: string | null
              last_name: string
              last_recommendation_sent_at: string | null
              last_recommendation_sent_date: string | null
              last_recommended_profile_id: string | null
              last_reengagement_sent_at: string | null
              last_similar_sent_date: string | null
              last_streak_date: string | null
              last_streak_reminder_sent_date: string | null
              latitude: number | null
              like_me_cooldown_until: string | null
              login_count: number | null
              longest_streak: number
              longitude: number | null
              love_style: string[] | null
              max_age: number | null
              max_distance: number | null
              messy_organized: number | null
              min_age: number | null
              notification_permission: string | null
              notification_permission_updated_at: string | null
              notification_prefs: NonNullable<Json>
              occupation: string | null
              perfect_first_date: string | null
              pets: string[] | null
              preference: string
              preferred_language: string | null
              profile_completion: number
              promo_code_used: string | null
              rated_app_at: string | null
              recommendation_sends_today: number
              relationship_intent: string | null
              sleeping_schedule: string | null
              smart_suggestions_enabled: boolean
              smoking: string | null
              social_media: string | null
              spontaneous_planner: number | null
              terms_accepted: boolean | null
              terms_accepted_at: string | null
              timezone: string | null
              total_swipe_count: number
              unlocked_countries: string[] | null
              updated_at: string | null
              visibility_boost_multiplier: number | null
              visibility_boost_until: string | null
              zip_code: string | null
            }[]
            SetofOptions: {
              from: "*"
              to: "profiles"
              isOneToOne: false
              isSetofReturn: true
            }
          }
      get_current_subscription_status: {
        Args: { p_user_id: string }
        Returns: {
          expires_at: string
          is_active: boolean
          plan_name: string
          status: string
        }[]
      }
      get_email_auth_providers: { Args: { p_email: string }; Returns: string[] }
      get_enabled_countries: {
        Args: Record<PropertyKey, never>
        Returns: {
          country_code: string
          country_name: string
        }[]
      }
      get_energy_match_pool: {
        Args: { p_allowed_genders: string[]; p_limit?: number }
        Returns: {
          id: string
          score: number
          tier: number
        }[]
      }
      get_icebreaker_for_match: { Args: { p_match: string }; Returns: Json }
      get_icebreaker_inbox: {
        Args: Record<PropertyKey, never>
        Returns: {
          age: number
          city: string
          created_at: string
          expires_at: string
          first_name: string
          id: string
          is_verified: boolean
          message: string
          photo_url: string
          photos: string[]
          sender_id: string
        }[]
      }
      get_icebreaker_pending_targets: {
        Args: Record<PropertyKey, never>
        Returns: string[]
      }
      get_icebreaker_quota: { Args: Record<PropertyKey, never>; Returns: Json }
      get_icebreaker_sent: {
        Args: Record<PropertyKey, never>
        Returns: {
          age: number
          city: string
          created_at: string
          expires_at: string
          first_name: string
          id: string
          is_verified: boolean
          message: string
          photo_url: string
          photos: string[]
          recipient_id: string
        }[]
      }
      get_icebreaker_status: { Args: { p_other: string }; Returns: Json }
      get_influencer_full_stats: {
        Args: { p_promo_code_id: string }
        Returns: Json
      }
      get_influencer_lead_demographics: {
        Args: { p_code: string; p_password: string }
        Returns: Json
      }
      get_influencer_referred_users: {
        Args: { p_code: string; p_password: string }
        Returns: Json
      }
      get_influencer_stats_usd: {
        Args: { p_promo_code_id: string }
        Returns: Json
      }
      get_likers_page: {
        Args: { p_limit?: number; p_offset?: number; p_user_id: string }
        Returns: {
          liked_at: string
          liker_id: string
        }[]
      }
      get_likers_teaser: {
        Args: { p_limit?: number; p_offset?: number }
        Returns: {
          age: number
          age_bucket: string
          city: string
          country: string
          is_premium: boolean
          liked_at: string
          liker_id: string
        }[]
      }
      get_my_boost: { Args: Record<PropertyKey, never>; Returns: Json }
      get_my_daily_picks: {
        Args: Record<PropertyKey, never>
        Returns: {
          age: number
          distance_km: number
          is_away: boolean
          is_decided: boolean
          is_out_of_range: boolean
          out_of_range_reason: string
          pick_date: string
          profile_id: string
          shared_trait: string
          slot: number
        }[]
      }
      get_my_notification_prefs: {
        Args: Record<PropertyKey, never>
        Returns: Json
      }
      get_my_profile_broadcast_messages: {
        Args: { p_limit?: number; p_offset?: number }
        Returns: {
          campaign_id: string
          created_at: string
          message: string
          profile_read_at: string
          recipient_id: string
          sent_at: string
          title: string
        }[]
      }
      get_my_profile_broadcast_unread_count: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      get_public_plan_prices: {
        Args: Record<PropertyKey, never>
        Returns: {
          africa_discount_usd: number
          default_international_currency: string
          default_international_price: number
          gold_price: number
          gold_week_price: number
          silver_week_price: number
        }[]
      }
      get_random_discover_profiles: {
        Args: {
          p_allowed_genders: string[]
          p_allowed_ids?: string[]
          p_archived: boolean
          p_country_codes: string[]
          p_excluded_ids?: string[]
          p_lat?: number
          p_limit?: number
          p_lon?: number
          p_radius_degrees?: number
        }
        Returns: {
          account_status: string | null
          active_session_count: number
          adinkra_symbols: string[] | null
          badge_count: number
          bio: string | null
          city: string | null
          communication_style: string[] | null
          country: string
          country_code: string | null
          created_at: string | null
          current_streak: number
          date_of_birth: string
          distance_preference: number | null
          drinking: string | null
          education_level: string | null
          email: string
          exercise_level: string | null
          face_descriptor: string | null
          family_plans: string | null
          favorites: NonNullable<Json>
          feed_random_weight: number
          first_name: string
          free_tonight: string | null
          fun_fact: string | null
          gender: string | null
          has_rated_app: boolean
          height_cm: number | null
          id: string
          industry: string | null
          interests: string[] | null
          introvert_extrovert: number | null
          is_admin: boolean | null
          is_archived: boolean | null
          is_custom_city: boolean | null
          is_verified: boolean
          languages: string[] | null
          last_app_open_at: string | null
          last_game_notification_sent_week: string | null
          last_googled: string | null
          last_login_at: string | null
          last_name: string
          last_recommendation_sent_at: string | null
          last_recommendation_sent_date: string | null
          last_recommended_profile_id: string | null
          last_reengagement_sent_at: string | null
          last_similar_sent_date: string | null
          last_streak_date: string | null
          last_streak_reminder_sent_date: string | null
          latitude: number | null
          like_me_cooldown_until: string | null
          login_count: number | null
          longest_streak: number
          longitude: number | null
          love_style: string[] | null
          max_age: number | null
          max_distance: number | null
          messy_organized: number | null
          min_age: number | null
          notification_permission: string | null
          notification_permission_updated_at: string | null
          notification_prefs: NonNullable<Json>
          occupation: string | null
          perfect_first_date: string | null
          pets: string[] | null
          preference: string
          preferred_language: string | null
          profile_completion: number
          promo_code_used: string | null
          rated_app_at: string | null
          recommendation_sends_today: number
          relationship_intent: string | null
          sleeping_schedule: string | null
          smart_suggestions_enabled: boolean
          smoking: string | null
          social_media: string | null
          spontaneous_planner: number | null
          terms_accepted: boolean | null
          terms_accepted_at: string | null
          timezone: string | null
          total_swipe_count: number
          unlocked_countries: string[] | null
          updated_at: string | null
          visibility_boost_multiplier: number | null
          visibility_boost_until: string | null
          zip_code: string | null
        }[]
        SetofOptions: {
          from: "*"
          to: "profiles"
          isOneToOne: false
          isSetofReturn: true
        }
      }
      get_sign_match_pool: {
        Args: {
          p_allowed_genders: string[]
          p_default_score?: number
          p_limit?: number
          p_nosign_score?: number
          p_scores: number[]
          p_signs: string[]
        }
        Returns: {
          id: string
          score: number
          tier: number
        }[]
      }
      get_smart_suggestion: { Args: { p_id: string }; Returns: Json }
      get_user_subscription: {
        Args: { user_id_param: string }
        Returns: {
          auto_renew: boolean
          expires_at: string
          features: Json
          next_billing_date: string
          plan_name: string
          status: string
        }[]
      }
      grant_streak_reward: {
        Args: { p_streak: number; p_user: string }
        Returns: undefined
      }
      handle_payment_failure: {
        Args: { p_reason?: string; p_user_id: string }
        Returns: boolean
      }
      handle_subscription_expiry: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      handle_subscription_payment: {
        Args: {
          p_amount: number
          p_currency?: string
          p_transaction_id: string
          p_user_id: string
        }
        Returns: boolean
      }
      has_unlimited_swipes: { Args: { p_user: string }; Returns: boolean }
      icebreaker_is_premium: { Args: { p_user: string }; Returns: boolean }
      icebreaker_limits: { Args: Record<PropertyKey, never>; Returns: Json }
      icebreaker_photos: { Args: { p_user: string }; Returns: string[] }
      icebreaker_push: {
        Args: {
          p_body: string
          p_dedupe: string
          p_match: string
          p_sender: string
          p_title: string
          p_user: string
        }
        Returns: undefined
      }
      icebreaker_window: {
        Args: { p_user: string }
        Returns: Record<string, unknown>
      }
      increment_ad_click: { Args: { ad_id: string }; Returns: undefined }
      increment_ad_impression: { Args: { ad_id: string }; Returns: undefined }
      increment_badge_count: { Args: { p_user_id: string }; Returns: number }
      increment_email_account_usage: {
        Args: { p_account_email: string; p_amount?: number }
        Returns: number
      }
      increment_redirect_clicks:
        | {
            Args: { redirect_id: string }
            Returns: {
              error: true
            } & "Could not choose the best candidate function between: public.increment_redirect_clicks(redirect_id => text), public.increment_redirect_clicks(redirect_id => uuid). Try renaming the parameters or the function itself in the database so function overloading can be resolved"
          }
        | {
            Args: { redirect_id: string }
            Returns: {
              error: true
            } & "Could not choose the best candidate function between: public.increment_redirect_clicks(redirect_id => text), public.increment_redirect_clicks(redirect_id => uuid). Try renaming the parameters or the function itself in the database so function overloading can be resolved"
          }
      increment_swipe_count: {
        Args: { user_id_param: string }
        Returns: number
      }
      increment_unread_count: {
        Args: { field_name: string; match_id_input: string }
        Returns: undefined
      }
      influencer_login: {
        Args: { code_input: string; password_input: string }
        Returns: Json
      }
      is_circle_verified_profile: {
        Args: {
          p: Omit<
            Database["public"]["Tables"]["profiles"]["Row"],
            Database["public"]["Tables"]["profiles"]["ComputedFields"]
          >
        }
        Returns: boolean
      }
      is_gold_member: { Args: { p_user: string }; Returns: boolean }
      is_test_member: { Args: { p_user: string }; Returns: boolean }
      kick_notification_worker: {
        Args: { p_function: string }
        Returns: undefined
      }
      like_and_usage_batched: {
        Args: {
          liked_id_param: string
          liker_id_param: string
          premium_param?: boolean
        }
        Returns: Json
      }
      like_reminder_copy: {
        Args: {
          p_count: number
          p_name: string
          p_premium: boolean
          p_variant: number
        }
        Returns: {
          body: string
          title: string
        }[]
      }
      like_reminder_settings: {
        Args: Record<PropertyKey, never>
        Returns: {
          day_end_hour: number
          day_start_hour: number
          enabled: boolean
          max_like_age: string
          max_per_day: number
          min_like_age: string
          repeat_gap: string
          spacing: string
        }[]
      }
      likers_teaser_photos: {
        Args: { p_limit?: number; p_offset?: number; p_user_id: string }
        Returns: {
          image_url: string
          liked_at: string
        }[]
      }
      likers_visible_cap: { Args: { p_user: string }; Returns: number }
      mark_match_messages_read: {
        Args: { p_match_id: string }
        Returns: undefined
      }
      mark_my_profile_broadcast_message_read: {
        Args: { p_recipient_id: string }
        Returns: boolean
      }
      mark_my_profile_broadcasts_read: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      mark_notification_opened: {
        Args: { p_notification_id: string }
        Returns: undefined
      }
      marketing_push_gate: { Args: { p_user_id: string }; Returns: string }
      marketing_push_hold: {
        Args: {
          p_compulsory?: boolean
          p_follow_up?: boolean
          p_generic?: boolean
          p_user_id: string
        }
        Returns: {
          hold_reason: string
          hold_until: string
        }[]
      }
      match_nudge_copy: {
        Args: { p_count: number; p_name: string; p_variant: number }
        Returns: {
          body: string
          title: string
        }[]
      }
      match_nudge_settings: { Args: Record<PropertyKey, never>; Returns: Json }
      matching_enabled: {
        Args: { p_layer: string; p_user: string }
        Returns: boolean
      }
      missed_notification_route: {
        Args: { p_user_id: string }
        Returns: {
          email: string
          first_name: string
          local_hour: number
          reason: string
          route: string
        }[]
      }
      nearest_world_place: {
        Args: { p_country_code: string; p_lat: number; p_lon: number }
        Returns: {
          admin1: string
          country_code: string
          id: number
          latitude: number
          longitude: number
          name: string
          population: number
        }[]
      }
      notification_enabled_count: {
        Args: { p_prefs: Json; p_suggestions: boolean }
        Returns: number
      }
      notification_group_enabled: {
        Args: { p_group: string; p_user: string }
        Returns: boolean
      }
      notification_group_for: {
        Args: { p_category: string; p_kind: string }
        Returns: string
      }
      pass_and_usage_batched: {
        Args: {
          passed_id_param: string
          passer_id_param: string
          premium_param: boolean
        }
        Returns: Json
      }
      pick_push_copy: {
        Args: { p_kind: string; p_user: string; p_vars?: Json }
        Returns: {
          body: string
          title: string
        }[]
      }
      pick_rotation_message: {
        Args: {
          p_active: boolean
          p_allow_premium_message: boolean
          p_country: string
          p_email: string
          p_is_premium: boolean
          p_local_now: string
          p_member_since: string
          p_send_at: string
          p_skip_titles: string[]
          p_window: string
        }
        Returns: {
          audience: string
          id: string
          title: string
        }[]
      }
      pick_shared_trait: {
        Args: {
          p_candidate_intent: string
          p_candidate_interests: string[]
          p_candidate_languages: string[]
          p_candidate_pets: string[]
          p_viewer_intent: string
          p_viewer_interests: string[]
          p_viewer_languages: string[]
          p_viewer_pets: string[]
        }
        Returns: string
      }
      placement_weight: { Args: { p_user: string }; Returns: number }
      plan_daily_pushes: { Args: { p_limit?: number }; Returns: number }
      prepare_scheduled_broadcast: {
        Args: { p_ahead?: string; p_grace?: string; p_schedule_id: string }
        Returns: {
          email: string
          local_date: string
          send_at: string
          send_time: string
          user_id: string
        }[]
      }
      preview_schedule_audience: {
        Args: {
          p_activity: string
          p_audience: string
          p_channel: string
          p_recipient_emails: string[]
          p_target_countries: string[]
        }
        Returns: {
          by_email: number
          by_push: number
          matched: number
          unreachable: number
        }[]
      }
      process_pending_welcome_notifications: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      process_referral_commission: {
        Args: {
          p_payment_amount: number
          p_payment_id: string
          p_user_id: string
        }
        Returns: Json
      }
      profile_completion_percent: {
        Args: {
          p: Omit<
            Database["public"]["Tables"]["profiles"]["Row"],
            Database["public"]["Tables"]["profiles"]["ComputedFields"]
          >
          p_photo_count: number
        }
        Returns: number
      }
      push_eligibility: {
        Args: {
          p_category: string
          p_dedupe_key?: string
          p_kind: string
          p_user_id: string
        }
        Returns: {
          allowed: boolean
          local_hour: number
          reason: string
          tier: string
        }[]
      }
      push_name: { Args: { p: string }; Returns: string }
      push_place: { Args: { p: string }; Returns: string }
      queue_hidden_ids: { Args: { p_viewer: string }; Returns: string[] }
      recommendation_compat_score: {
        Args: {
          p_c_favorites: Json
          p_c_ie: number
          p_c_intent: string
          p_c_interests: string[]
          p_c_languages: string[]
          p_c_mo: number
          p_c_sp: number
          p_distance_km: number
          p_v_favorites: Json
          p_v_ie: number
          p_v_intent: string
          p_v_interests: string[]
          p_v_languages: string[]
          p_v_mo: number
          p_v_sp: number
        }
        Returns: number
      }
      recommendation_excluded_ids: {
        Args: { p_user_id: string }
        Returns: string[]
      }
      recommendation_music_artists: {
        Args: { p_favorites: Json }
        Returns: string[]
      }
      recommendation_push_copy: {
        Args: {
          p_count: number
          p_kind: string
          p_person: string
          p_variant: number
          p_viewer_name: string
        }
        Returns: {
          body: string
          title: string
        }[]
      }
      record_app_open: {
        Args: { p_notification_permission?: string; p_timezone?: string }
        Returns: undefined
      }
      record_daily_active_count: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      record_daily_login: {
        Args: { p_user_id: string }
        Returns: {
          current_streak: number
          is_new_day: boolean
          longest_streak: number
        }[]
      }
      record_premium_subscription: {
        Args: { p_user_id: string }
        Returns: undefined
      }
      record_profile_view: {
        Args: { p_source?: string; p_viewed_id: string }
        Returns: Json
      }
      refresh_profile_exposure: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      reject_image: {
        Args: { admin_notes?: string; image_id: string }
        Returns: boolean
      }
      release_stale_broadcast_recipients: {
        Args: { p_stale_after: string }
        Returns: number
      }
      release_worker_lock: { Args: { p_name: string }; Returns: undefined }
      remove_email_suppression: {
        Args: { target_email: string }
        Returns: boolean
      }
      request_influencer_payout: {
        Args: { p_amount_ghs: number; p_code: string; p_password: string }
        Returns: Json
      }
      reset_badge_count: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      respond_icebreaker: {
        Args: { p_accept: boolean; p_block?: boolean; p_id: string }
        Returns: Json
      }
      run_interval_broadcasts: {
        Args: Record<PropertyKey, never>
        Returns: number
      }
      schedule_audience: {
        Args: {
          p_activity: string
          p_audience: string
          p_recipient_emails: string[]
          p_skip_night: boolean
          p_target_countries: string[]
        }
        Returns: {
          can_email: boolean
          email: string
          has_device: boolean
          user_id: string
        }[]
      }
      schedule_runs_on: {
        Args: {
          p_anchor: string
          p_day: string
          p_days: string[]
          p_every_n_days: number
          p_repeat: string
        }
        Returns: boolean
      }
      search_world_places: {
        Args: { p_country_code: string; p_limit?: number; p_query: string }
        Returns: {
          admin1: string
          country_code: string
          id: number
          latitude: number
          longitude: number
          name: string
          population: number
        }[]
      }
      send_boost_end_pushes: {
        Args: { p_now?: string; p_only_users?: string[] }
        Returns: number
      }
      send_boost_nudges: {
        Args: { p_now?: string; p_only_users?: string[] }
        Returns: number
      }
      send_game_notifications: {
        Args: { p_remaining_days?: number }
        Returns: undefined
      }
      send_icebreaker: {
        Args: { p_message: string; p_recipient: string }
        Returns: Json
      }
      send_like_reminders: {
        Args: { p_now?: string; p_only_users?: string[] }
        Returns: number
      }
      send_match_nudges: {
        Args: { p_dry_run?: boolean; p_now?: string; p_only_users?: string[] }
        Returns: {
          nudge_body: string
          nudge_kind: string
          nudge_match_ids: string[]
          nudge_sent: boolean
          nudge_title: string
          nudge_user: string
        }[]
      }
      send_recommendation_notifications: {
        Args: { p_row_key?: string }
        Returns: undefined
      }
      send_reengagement_notifications: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      send_schedule_now: { Args: { p_schedule_id: string }; Returns: number }
      send_schedule_test: {
        Args: { p_emails: string[]; p_schedule_id: string }
        Returns: number
      }
      send_smart_suggestions: {
        Args: {
          p_dry_run?: boolean
          p_limit?: number
          p_now?: string
          p_only_users?: string[]
        }
        Returns: number
      }
      send_streak_broken_notifications: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      send_streak_reminder_notifications: {
        Args: Record<PropertyKey, never>
        Returns: undefined
      }
      set_influencer_password: {
        Args: {
          p_new_password: string
          p_promo_code_id: string
          p_token: string
        }
        Returns: Json
      }
      set_my_notification_pref: {
        Args: { p_key: string; p_on: boolean }
        Returns: Json
      }
      smart_shared_trait: {
        Args: {
          p_candidate_intent: string
          p_candidate_interests: string[]
          p_candidate_languages: string[]
          p_candidate_pets: string[]
          p_viewer_intent: string
          p_viewer_interests: string[]
          p_viewer_languages: string[]
          p_viewer_pets: string[]
        }
        Returns: {
          both_phrase: string
          tease: string
        }[]
      }
      smart_suggestion_copy: {
        Args: {
          p_age: number
          p_both: string
          p_city: string
          p_name: string
          p_premium: boolean
          p_seed: number
          p_tease: string
          p_viewer: string
        }
        Returns: {
          body: string
          title: string
        }[]
      }
      stop_schedule_sends: {
        Args: { p_reason: string; p_schedule_id: string }
        Returns: number
      }
      take_streak_reward: { Args: Record<PropertyKey, never>; Returns: Json }
      test_subscription_info: { Args: { user_id_param: string }; Returns: Json }
      trim_feed_boosts: { Args: Record<PropertyKey, never>; Returns: number }
      try_acquire_worker_lock: {
        Args: { p_name: string; p_seconds: number }
        Returns: boolean
      }
      undecided_likers: {
        Args: { p_now?: string; p_user_id: string }
        Returns: {
          first_name: string
          liked_at: string
          liker_id: string
        }[]
      }
      undo_pass: { Args: { target_param: string }; Returns: Json }
      update_user_usage: {
        Args: {
          increment_by?: number
          usage_type: string
          user_id_param: string
        }
        Returns: Json
      }
      user_is_premium_now: { Args: { p_user_id: string }; Returns: boolean }
      user_last_active_at: { Args: { p_user_id: string }; Returns: string }
      user_last_open_at: { Args: { p_user_id: string }; Returns: string }
      user_timezone: {
        Args: { p_country_code: string; p_timezone: string }
        Returns: string
      }
      valid_send_times: { Args: { p_times: string[] }; Returns: boolean }
      validate_promo_code: { Args: { code_input: string }; Returns: Json }
      validate_promo_code_setup_link: {
        Args: { p_promo_code_id: string; p_token: string }
        Returns: Json
      }
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends (DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never) = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends (DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never) = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends (PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never) = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {},
  },
} as const
