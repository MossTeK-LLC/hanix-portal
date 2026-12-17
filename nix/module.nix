{ config, lib, pkgs, ... }:
let settings = config.services.hanixPortal;
in {
  options.services.hanixPortal = {
    enable = lib.mkEnableOption "the HaNix portal";
    package = lib.mkOption { type = lib.types.package; };
    tokenFile = lib.mkOption { type = lib.types.path; };
    host = lib.mkOption { type = lib.types.str; default = "127.0.0.1"; };
    endpoints = lib.mkOption { type = lib.types.listOf lib.types.str; default = [ "127.0.0.1" ]; };
    port = lib.mkOption { type = lib.types.port; default = 8080; };
  };
  config = lib.mkIf settings.enable {
    systemd.services.hanix-portal = {
      description = "HaNix portal";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      serviceConfig = {
        ExecStart = lib.concatStringsSep " " ([ "${settings.package}/bin/hanix-portal" "--host" settings.host "--port" (toString settings.port) ] ++ lib.concatMap (endpoint: [ "--endpoint" endpoint ]) settings.endpoints);
        EnvironmentFile = settings.tokenFile;
        Environment = [
          "HANIX_PORTAL_HOST=${settings.host}"
          "HANIX_PORTAL_PORT=${toString settings.port}"
          "HANIX_PORTAL_ENDPOINTS=${lib.concatStringsSep "," settings.endpoints}"
          "HANIX_PORTAL_DB=/var/lib/hanix-portal/portal.db"
        ];
        DynamicUser = true;
        StateDirectory = "hanix-portal";
        Environment = "HANIX_PORTAL_PASSWORD_FILE=/var/lib/hanix-portal/password.hash";
        Restart = "on-failure";
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
      };
    };
  };
}
