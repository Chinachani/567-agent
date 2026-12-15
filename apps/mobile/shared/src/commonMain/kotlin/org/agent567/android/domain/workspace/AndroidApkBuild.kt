package org.agent567.android.domain.workspace

internal const val APK_BUILD_SCRIPT = "build_apk.py"
internal const val APK_BUILD_COMMAND = "python -I $APK_BUILD_SCRIPT"
internal const val APK_BUILD_TOOLS = "python kotlin aapt aapt2 d8 apksigner curl libc++ openssl"
internal const val APK_INSTALL_TOOLS = "pkg install $APK_BUILD_TOOLS"
internal const val APK_OUTPUT = "app/build/outputs/apk/debug/app-debug.apk"

// This file belongs to the generated project. It runs under Termux, with no desktop build service.
internal const val ANDROID_DEBUG_BUILDER = """# Kotlin starter only. Use Gradle for additional libraries, plugins or build variants.
from pathlib import Path
import fcntl
import hashlib
import os
import re
import shutil
import subprocess
import tempfile
import xml.etree.ElementTree as ET
import zipfile

root = Path(__file__).resolve().parent
main = root / 'app/src/main'
output = root / '$APK_OUTPUT'
private = Path.home() / '.567agent' / 'android'
private.mkdir(parents=True, exist_ok=True, mode=0o700)
config = (root / 'app/build.gradle.kts').read_text()


def setting(name):
    match = re.search(r'^\s*' + name + r'\s*=\s*(?:"([^"\n]+)"|(\d+))\s*$', config, re.M)
    if not match:
        raise SystemExit('无法读取 ' + name + '，自定义构建配置请使用 Gradle。')
    return match[1] or match[2]


def run(*args):
    print('正在运行', args[0], flush=True)
    result = subprocess.run(args, cwd=build)
    if result.returncode:
        raise SystemExit(str(args[0]) + ' 执行失败，请检查上方日志。')


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def dependency(name, url, sha256, member=None):
    target = private / name
    if target.is_file() and digest(target) == sha256:
        return target
    print('下载并校验', name, flush=True)
    download = build / 'download'
    run('curl', '--proto', '=https', '--fail', '--silent', '--show-error', '--location',
        '--max-time', '240', '--max-filesize', '80000000', '-o', download, url)
    if member:
        if digest(download) != '37607369a28c5b640b3a7998868d45898ebcb777565a0e85f9acf36f29631d2e':
            raise SystemExit('Android SDK 下载包校验失败，请检查网络后重试。')
        with zipfile.ZipFile(download) as archive:
            with archive.open(member) as source, (build / name).open('wb') as dest:
                shutil.copyfileobj(source, dest)
        download = build / name
    if digest(download) != sha256:
        raise SystemExit(name + ' 校验失败，请检查下载来源或网络后重试。')
    download.replace(target)
    return target


for tool in ['kotlinc', 'javac', 'aapt2', 'd8', 'zipalign', 'keytool', 'apksigner', 'curl']:
    if not shutil.which(tool):
        raise SystemExit('缺少 ' + tool + '，请在 Termux 运行 $APK_INSTALL_TOOLS')

if setting('compileSdk') != '36' or list(main.rglob('*.java')):
    raise SystemExit('手机快速构建适用于 SDK 36 的纯 Kotlin 模板，请改用 Gradle 构建此项目。')

with tempfile.TemporaryDirectory(dir=private, prefix='build-') as tmp:
    build = Path(tmp)
    android = dependency(
        'android-36.jar', 'https://dl.google.com/android/repository/platform-36_r02.zip',
        'd9eb9da824d9e247a352f570f01e1169e725b2954bca9e283a71786c59b59f9a', 'android-36/android.jar')
    # Match the Kotlin metadata level supported by Termux D8.
    runtime = dependency(
        'kotlin-stdlib-2.4.10.jar',
        'https://repo.maven.apache.org/maven2/org/jetbrains/kotlin/kotlin-stdlib/2.4.10/kotlin-stdlib-2.4.10.jar',
        '4ec0293bc3751423b203f1d8493251c57c42e73eb6377a6b8560d0974ff0a6df')
    minimum = setting('minSdk')
    ET.register_namespace('android', 'http://schemas.android.com/apk/res/android')
    manifest = ET.parse(main / 'AndroidManifest.xml')
    manifest.getroot().set('package', setting('namespace'))
    manifest.write(build / 'AndroidManifest.xml', encoding='utf-8')
    run('aapt2', 'compile', '--dir', main / 'res', '-o', 'resources.zip')
    assets = ['-A', main / 'assets'] if (main / 'assets').is_dir() else []
    run('aapt2', 'link', '-I', android, '--manifest', 'AndroidManifest.xml', '--java', 'generated',
        '--min-sdk-version', minimum, '--target-sdk-version', setting('targetSdk'),
        '--version-code', setting('versionCode'), '--version-name', setting('versionName'),
        '--rename-manifest-package', setting('applicationId'), *assets, '-o', 'app.apk', 'resources.zip')
    run('javac', '-Xlint:-options', '-source', '8', '-target', '8', '-bootclasspath', android,
        '-d', 'classes', *build.glob('generated/**/*.java'))
    sources = [p for p in [main / 'java', main / 'kotlin'] if p.is_dir()]
    run('kotlinc', '-J-Dkotlin.colors.enabled=false', '-language-version', '2.4', '-no-stdlib',
        *sources, '-classpath', os.pathsep.join([str(android), str(runtime), 'classes']),
        '-d', 'classes', '-jvm-target', '1.8')
    run('d8', '--min-api', minimum, '--lib', android, '--output', '.', runtime, *build.glob('classes/**/*.class'))
    with zipfile.ZipFile(build / 'app.apk', 'a', compression=zipfile.ZIP_DEFLATED) as archive:
        for dex in build.glob('classes*.dex'):
            archive.write(dex, dex.name)
    run('zipalign', '4', 'app.apk', 'aligned.apk')
    key = private / 'debug.keystore'
    with (private / 'sign.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not key.exists():
            run('keytool', '-genkeypair', '-keystore', 'new.keystore', '-alias', 'androiddebugkey',
                '-keyalg', 'RSA', '-keysize', '2048', '-validity', '10000',
                '-dname', 'CN=Android Debug,O=Android,C=US', '-storepass', 'android', '-keypass', 'android')
            (build / 'new.keystore').replace(key)
    run('apksigner', 'sign', '--ks', key, '--ks-pass', 'pass:android', '--out', 'signed.apk', 'aligned.apk')
    run('apksigner', 'verify', 'signed.apk')
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=output.parent, delete=False) as partial:
        try:
            with (build / 'signed.apk').open('rb') as source:
                shutil.copyfileobj(source, partial)
            partial.close()
            os.replace(partial.name, output)
        finally:
            Path(partial.name).unlink(missing_ok=True)
    print('调试 APK 已生成并通过签名校验', output)
"""
