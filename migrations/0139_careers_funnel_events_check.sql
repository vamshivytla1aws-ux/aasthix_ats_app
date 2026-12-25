-- Align careers_funnel_events_type_check with all events emitted by
-- app/api/careers/track/route.ts and SingleJobCareersPage.tsx.
-- Strictly additive & idempotent.

BEGIN;

DO $$
BEGIN
  IF to_regclass('public.careers_funnel_events') IS NOT NULL THEN
    ALTER TABLE careers_funnel_events
      DROP CONSTRAINT IF EXISTS careers_funnel_events_type_check;

    ALTER TABLE careers_funnel_events
      ADD CONSTRAINT careers_funnel_events_type_check
      CHECK (
        event_type IN (
          'view_job_list',
          'view_jd',
          'start_apply',
          'submit_success',
          'resume_file_selected',
          'apply_submit_click',
          'share_modal_open',
          'linkedin_ai_draft_requested',
          'linkedin_ai_draft_generated',
          'linkedin_ai_draft_failed',
          'linkedin_ai_preview_edited',
          'linkedin_ai_copy_and_share',
          'copy_public_link',
          'share_linkedin_click',
          'share_x_click',
          'copy_instagram_caption',
          'copy_short_caption',
          'copy_ready_post_text',
          'open_public_page'
        )
      ) NOT VALID;
  END IF;
END $$;

COMMIT;
