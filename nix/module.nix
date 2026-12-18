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
    databasePath = lib.mkOption { type = lib.types.str; default = "/var/lib/hanix-portal/portal.db"; };
    user = lib.mkOption { type = lib.types.str; default = "hanix-portal"; };
    group = lib.mkOption { type = lib.types.str; default = "hanix-portal"; };
    oidcSecretFile = lib.mkOption { type = lib.types.nullOr lib.types.path; default = null; };
    publicOrigin = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; description = "Trusted public origin used for reverse-proxy request validation."; };
    registryApps = lib.mkOption { type = lib.types.str; default = "[]"; };
    bootstrap = lib.mkOption { type = lib.types.bool; default = false; description = "Enable one-time admin/admin bootstrap for an isolated trusted install."; };
  };
  config = lib.mkIf settings.enable {
    users.groups.${settings.group} = { gid = 992; };
    users.users.${settings.user} = { isSystemUser = true; uid = 992; group = settings.group; };
    systemd.services.hanix-portal = {
      description = "HaNix portal";
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      unitConfig.RequiresMountsFor = [ settings.databasePath ];
      serviceConfig = {
        ExecStart = lib.concatStringsSep " " ([ "${settings.package}/bin/hanix-portal" "--host" settings.host "--port" (toString settings.port) ] ++ lib.concatMap (endpoint: [ "--endpoint" endpoint ]) settings.endpoints);
        EnvironmentFile = settings.tokenFile;
        Environment = [
          "HANIX_PORTAL_HOST=${settings.host}"
          "HANIX_PORTAL_PORT=${toString settings.port}"
          "HANIX_PORTAL_ENDPOINTS=${lib.concatStringsSep "," settings.endpoints}"
          "HANIX_PORTAL_DB=${settings.databasePath}"
          "HANIX_PORTAL_BOOTSTRAP=${if settings.bootstrap then "true" else "false"}"
          "HANIX_PORTAL_PASSWORD_FILE=/var/lib/hanix-portal/password.hash"
          "HANIX_REGISTRY_APPS_B64=${settings.registryApps}"
        ] ++ lib.optional (settings.publicOrigin != null) "HANIX_PORTAL_PUBLIC_ORIGIN=${settings.publicOrigin}";
        User = settings.user;
        Group = settings.group;
        Restart = "on-failure";
        NoNewPrivileges = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        ReadWritePaths = [ (builtins.dirOf settings.databasePath) ];
        LoadCredential = lib.optional (settings.oidcSecretFile != null) "hanix-oidc:${settings.oidcSecretFile}";
      };
    };
  };
}
