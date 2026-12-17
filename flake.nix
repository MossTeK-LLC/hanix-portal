{
  description = "HaNix registry-managed portal";
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-24.11";
  outputs = { nixpkgs, ... }:
    let
      system = "x86_64-linux";
      pkgs = import nixpkgs { inherit system; };
    in {
      packages.${system}.default = pkgs.stdenvNoCC.mkDerivation {
        pname = "hanix-portal";
        version = "0.2.0";
        src = ./.;
        nativeBuildInputs = [ pkgs.bun ];
        buildPhase = ''
          bun build web/main.js --outdir dist --minify
        '';
        installPhase = ''
          mkdir -p $out/lib/hanix-portal $out/bin
          cp -r dist server package.json bun.lock $out/lib/hanix-portal/
          cp web/index.html web/theme.css $out/lib/hanix-portal/dist/
          cat > $out/bin/hanix-portal <<EOF
          #!${pkgs.bash}/bin/bash
          exec ${pkgs.bun}/bin/bun $out/lib/hanix-portal/server/server.js "\$@"
          EOF
          chmod +x $out/bin/hanix-portal
        '';
      };
      nixosModules.default = ./nix/module.nix;
      checks.${system}.package = pkgs.runCommand "hanix-portal-package" { } ''
        test -e ${./server/server.js}
        test -e ${./bun.lock}
        touch $out
      '';
    };
}
