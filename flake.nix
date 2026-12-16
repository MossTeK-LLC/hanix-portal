{
  description = "HaNix registry-managed portal";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
  outputs = { nixpkgs, ... }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; };
    in {
      packages.${system}.default = pkgs.python3Packages.buildPythonApplication {
        pname = "hanix-portal";
        version = "0.1.0";
        pyproject = true;
        src = ./.;
        build-system = [ pkgs.python3Packages.setuptools ];
        propagatedBuildInputs = [ pkgs.python3Packages.etcd3 ];
      };
      nixosModules.default = ./nix/module.nix;
      checks.${system}.package = pkgs.runCommand "hanix-portal-package" { } ''
        test -e ${./src/hanix_portal/app.py}
        touch $out
      '';
    };
}
