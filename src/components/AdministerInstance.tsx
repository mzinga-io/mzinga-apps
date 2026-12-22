import { Button } from "mzinga/components/elements";
import { useConfig } from "mzinga/components/utilities";
import React, { useEffect, useState } from "react";
import { createUseStyles } from "react-jss";
import { ToastContainer, toast } from "react-toastify";
const useStyles = createUseStyles({
  buttons: {
    display: "flex",
    justifyContent: "flex-end",
    "& button": {
      margin: "0 8px",
      "&:last-of-type": {
        marginRight: 0,
      },
    },
    "& .hidden": {
      display: "none",
    },
  },
});
const AdministerInstance: React.FC = () => {
  const [userInfo, setUserInfo] = useState(null);
  const [isRestarting, setIsRestarting] = useState(false);
  const config = useConfig();
  if (!(config && config.serverURL)) {
    return null;
  }
  const {
    routes: { api },
    serverURL,
  } = config;
  const classes = useStyles();
  useEffect(() => {
    const getUserInfo = async () => {
      const userData = await fetch(`${serverURL}${api}/users/me`).then((res) =>
        res.json(),
      );
      setUserInfo(userData.user);
    };
    getUserInfo();
  }, [serverURL, api, setUserInfo]);
  const restart = async () => {
    setIsRestarting(true);
    toast.info(
      "MZinga backoffice is restarting. It will take some seconds, please wait before reloading the page...",
      {
        autoClose: false,
        hideProgressBar: true,
      },
    );
    const response = await fetch(
      `${serverURL}${api}/management/v1/instances/restart`,
      { method: "POST", credentials: "include" },
    ).catch(() => null);
    const body = response ? await response.json().catch(() => ({})) : {};
    if (response?.status === 202 && body.operationId) {
      // Rolling restart: pods are replaced one at a time.
      toast.dismiss();
      toast.success(
        "Rolling restart started: the instances are replaced one at a time. With two or more replicas the backoffice stays available.",
        { autoClose: 10000 },
      );
      setIsRestarting(false);
    } else if (response?.status === 501) {
      // Outside Kubernetes, or without the chart's restart permission.
      toast.dismiss();
      toast.warning(
        "This installation can't restart itself: restart the Mzinga Deployments by hand.",
      );
      setIsRestarting(false);
    } else if (response && !response.ok) {
      toast.dismiss();
      toast.error("The restart failed. Check the audit log for details.");
      setIsRestarting(false);
    }
  };
  return (
    userInfo &&
    (userInfo.roles || []).includes("admin") && (
      <div className={classes.buttons}>
        <Button onClick={restart} disabled={isRestarting}>
          Restart instance
        </Button>
        <ToastContainer
          aria-label="Notifications Alt+T"
          position="bottom-center"
          autoClose={10000}
          hideProgressBar={false}
          newestOnTop={false}
          closeOnClick
          rtl={false}
          pauseOnFocusLoss={false}
        />
      </div>
    )
  );
};

export default AdministerInstance;
