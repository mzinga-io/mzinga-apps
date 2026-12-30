import { useConfig } from "mzinga/components/utilities";
import React, { useEffect, useState } from "react";
import {
  DescribeRules,
  PASSWORD_RULES_PATH,
  type PasswordRules,
} from "../../passwords/PasswordModel";

/** Says what a new password needs, before Mzinga refuses it. */
const PasswordRulesField: React.FC = () => {
  const { serverURL, routes } = useConfig();
  const [rules, setRules] = useState<PasswordRules | null>(null);

  useEffect(() => {
    let isCurrent = true;
    fetch(`${serverURL}${routes.api}/users${PASSWORD_RULES_PATH}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((found) => isCurrent && setRules(found))
      .catch(() => undefined);
    return () => {
      isCurrent = false;
    };
  }, [routes.api, serverURL]);

  return rules ? (
    <p className="field-description" style={{ marginBottom: "24px" }}>
      <span>
        <strong>A new password needs:</strong> {DescribeRules(rules)}
      </span>
    </p>
  ) : null;
};

export default PasswordRulesField;
