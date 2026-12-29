-- Create a narrowly scoped, idempotent RPC for the first personal workspace.
-- The owner is derived exclusively from auth.uid(); callers cannot choose another owner.
CREATE OR REPLACE FUNCTION public.create_personal_workspace(p_name text DEFAULT NULL)
RETURNS TABLE(workspace_id uuid, workspace_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor uuid := (SELECT auth.uid());
  v_label text := COALESCE(NULLIF(btrim(p_name), ''), 'Mon Espace Personnel');
  v_workspace public.workspaces%ROWTYPE;
BEGIN
  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF char_length(v_label) > 120 THEN
    RAISE EXCEPTION 'Workspace name must not exceed 120 characters'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent creation attempts for the same account.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_actor::text, 0)
  );

  -- Idempotent: return the existing personal workspace rather than creating a duplicate.
  SELECT w.*
    INTO v_workspace
    FROM public.workspaces AS w
   WHERE w.owner_user_id = v_actor
     AND w.type = 'personal'
   ORDER BY w.created_at
   LIMIT 1;

  IF FOUND THEN
    IF v_workspace.status <> 'active' THEN
      RAISE EXCEPTION 'A personal workspace already exists but is not active'
        USING ERRCODE = '55000';
    END IF;
    RETURN QUERY SELECT v_workspace.id, v_workspace.name;
    RETURN;
  END IF;

  INSERT INTO public.workspaces (type, owner_user_id, name)
  VALUES ('personal', v_actor, v_label)
  RETURNING * INTO v_workspace;

  RETURN QUERY SELECT v_workspace.id, v_workspace.name;
END;
$function$;

REVOKE ALL ON FUNCTION public.create_personal_workspace(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_personal_workspace(text) FROM anon;
REVOKE ALL ON FUNCTION public.create_personal_workspace(text) FROM authenticated;
GRANT EXECUTE ON FUNCTION public.create_personal_workspace(text) TO authenticated;
