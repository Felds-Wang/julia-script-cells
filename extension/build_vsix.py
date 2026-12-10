"""Build a VSIX with only extension code and the locked parser's runtime files."""

import json
from pathlib import Path
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

EXTENSION = Path(__file__).resolve().parent

CONTENT_TYPES = """<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="vsixmanifest" ContentType="text/xml"/>
    <Default Extension="js" ContentType="application/javascript"/>
    <Default Extension="cjs" ContentType="application/javascript"/>
    <Default Extension="json" ContentType="application/json"/>
    <Default Extension="jl" ContentType="text/plain"/>
    <Default Extension="LICENSE" ContentType="text/plain"/>
</Types>
"""


def render_manifest(package):
    manifest = {name: escape(package[name], {'"': '&quot;'}) for name in
                ('name', 'version', 'publisher', 'displayName', 'description')}
    engine = escape(package['engines']['vscode'], {'"': '&quot;'})
    proposals = escape(','.join(package['enabledApiProposals']), {'"': '&quot;'})
    return f"""<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
    <Metadata>
        <Identity Language="en-US" Id="{manifest['name']}" Version="{manifest['version']}" Publisher="{manifest['publisher']}"/>
        <DisplayName>{manifest['displayName']}</DisplayName>
        <Description xml:space="preserve">{manifest['description']}</Description>
        <Tags>julia,notebooks</Tags>
        <Categories>Programming Languages</Categories>
        <GalleryFlags>Public</GalleryFlags>
        <Properties>
            <Property Id="Microsoft.VisualStudio.Code.Engine" Value="{engine}"/>
            <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="workspace"/>
            <Property Id="Microsoft.VisualStudio.Code.EnabledApiProposals" Value="{proposals}"/>
            <Property Id="Microsoft.VisualStudio.Code.ExecutesCode" Value="true"/>
        </Properties>
    </Metadata>
    <Installation>
        <InstallationTarget Id="Microsoft.VisualStudio.Code"/>
    </Installation>
    <Dependencies/>
    <Assets>
        <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    </Assets>
</PackageManifest>
"""


def write_entry(archive, name, data):
    # Set the metadata explicitly so a rebuild does not depend on mtimes or umask.
    entry = ZipInfo(name)
    entry.create_system = 3
    entry.external_attr = 0o100644 << 16
    archive.writestr(entry, data, compress_type=ZIP_DEFLATED)


def main():
    package = json.loads((EXTENSION / 'package.json').read_text(encoding='utf-8'))
    lock = json.loads((EXTENSION / 'package-lock.json').read_text(encoding='utf-8'))
    paths = ['package.json', *package['files']]
    for dependency, metadata in lock['packages'].items():
        if not dependency:
            continue
        installed = EXTENSION / dependency / 'package.json'
        if not installed.exists() or json.loads(installed.read_text(encoding='utf-8'))['version'] != metadata['version']:
            raise SystemExit('Run npm ci in extension/ before packaging.')
        paths.extend(f'{dependency}/{file}' for file in ('package.json', 'dist/index.cjs', 'LICENSE'))

    destination = EXTENSION.parent / 'dist' / f"{package['name']}-{package['version']}.vsix"
    destination.parent.mkdir(parents=True, exist_ok=True)
    resources = {f'extension/{name}': (EXTENSION / name).read_bytes() for name in paths}
    with ZipFile(destination, 'w') as archive:
        write_entry(archive, '[Content_Types].xml', CONTENT_TYPES)
        write_entry(archive, 'extension.vsixmanifest', render_manifest(package))
        for name, data in sorted(resources.items()):
            write_entry(archive, name, data)
    print(destination)


if __name__ == '__main__':
    main()
