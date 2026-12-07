"""Build a zero-dependency .vsix package for Antigravity IDE / VS Code."""

import json
import pathlib
import zipfile

root = pathlib.Path(__file__).resolve().parent
pkg = json.loads((root / "package.json").read_text(encoding="utf-8"))
version = pkg["version"]
name = pkg["name"]
publisher = pkg["publisher"]
vsix = root / f"{name}-{version}.vsix"

content_types = """<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension=".json" ContentType="application/json" />
  <Default Extension=".js" ContentType="application/javascript" />
  <Default Extension=".md" ContentType="text/markdown" />
  <Default Extension=".vsixmanifest" ContentType="text/xml" />
</Types>
"""

manifest = f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="{name}" Version="{version}" Publisher="{publisher}" />
    <DisplayName>Antigravity Token &amp; Context Tracker</DisplayName>
    <Description xml:space="preserve">{pkg["description"]}</Description>
    <Tags>antigravity,tokens,context-window</Tags>
    <Categories>Other</Categories>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code" />
  </Installation>
  <Dependencies />
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true" />
  </Assets>
</PackageManifest>
"""

with zipfile.ZipFile(vsix, "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("[Content_Types].xml", content_types)
    z.writestr("extension.vsixmanifest", manifest)
    for fname in ("package.json", "extension.js", "parser.js", "README.md", "LICENSE"):
        z.write(root / fname, f"extension/{fname}")

print(f"Built {vsix.name} ({vsix.stat().st_size} bytes)")
