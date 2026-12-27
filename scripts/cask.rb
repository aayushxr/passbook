cask "passbook" do
  version "VERSION"
  sha256 "SHA256"

  url "https://github.com/aayushxr/passbook/releases/download/v#{version}/passbook-#{version}.zip"
  name "passbook"
  desc "Local ledger made from the texts your bank sends"
  homepage "https://github.com/aayushxr/passbook"

  depends_on arch: :arm64
  depends_on macos: ">= :tahoe"

  app "passbook.app"

  uninstall quit: "io.github.aayushxr.passbook.app"

  zap launchctl: [
        "io.github.aayushxr.passbook.collect",
        "io.github.aayushxr.passbook.serve",
        "io.github.aayushxr.passbook.tunnel",
      ],
      trash:     "~/Library/Preferences/io.github.aayushxr.passbook.app.plist"

  caveats <<~EOS
    Before you uninstall passbook, open its Settings, General, and click Remove… beside
    Background jobs. Your ledger stays in ~/Library/Application Support/passbook.
  EOS
end
