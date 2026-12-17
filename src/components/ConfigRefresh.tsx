import { useAuth } from "mzinga/components/utilities";
import React, { useEffect } from "react";
import { AdminConfigState } from "../customizations/AdminConfigState";

const RELOADED_KEY = "mzinga:config-reloaded-after-login";

/**
 * The admin UI reads the custom entities from an endpoint for logged-in
 * users (GET /api/admin/custom-collections). A tab opened on the login page
 * builds its config without them: once the user has logged in, reload the
 * page so the config includes them. Once per tab, so a user who still can't
 * read them doesn't loop.
 */
const ConfigRefresh: React.FC<{ children?: React.ReactNode }> = ({
  children,
}) => {
  const { user } = useAuth();
  useEffect(() => {
    if (!user || !AdminConfigState.loadedWithoutUser) {
      return;
    }
    if (window.sessionStorage.getItem(RELOADED_KEY)) {
      return;
    }
    window.sessionStorage.setItem(RELOADED_KEY, "1");
    window.location.reload();
  }, [user]);
  useEffect(() => {
    // The config loaded with the custom entities: a later login may reload again.
    if (user && !AdminConfigState.loadedWithoutUser) {
      window.sessionStorage.removeItem(RELOADED_KEY);
    }
  }, [user]);
  return <>{children}</>;
};

export default ConfigRefresh;
