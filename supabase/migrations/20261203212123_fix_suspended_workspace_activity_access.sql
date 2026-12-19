CREATE OR REPLACE FUNCTION app_private.has_activity_access(
  target_activity_id uuid,
  target_workspace_id uuid
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT
    app_private.is_workspace_manager(target_workspace_id)
    OR (
      app_private.is_workspace_member(target_workspace_id)
      AND EXISTS (
        SELECT 1
        FROM public.activity_members am
        WHERE am.activity_id = target_activity_id
          AND am.workspace_id = target_workspace_id
          AND am.user_id = (SELECT auth.uid())
          AND am.status = 'active'
      )
    );
$function$;