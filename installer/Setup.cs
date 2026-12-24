using System;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Windows.Forms;
using Microsoft.Win32;

internal static class Setup
{
    private const string Product = "DSHCadReader";

    [STAThread]
    private static int Main(string[] args)
    {
        bool interactive = args.Length == 0;
        string staging = null;
        try
        {
            string version;
            var assembly = Assembly.GetExecutingAssembly();
            using (var reader = new StreamReader(assembly.GetManifestResourceStream("Version.txt")))
                version = reader.ReadToEnd().Trim();
            string destination = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs", Product, version);
            if (!interactive)
            {
                if (args.Length != 2 || args[0] != "--install-dir" || !Path.IsPathRooted(args[1]))
                    throw new ArgumentException("Usage: Setup.exe --install-dir <absolute path>");
                destination = Path.GetFullPath(args[1]);
            }
            if (!Environment.Is64BitOperatingSystem)
                throw new InvalidOperationException("需要 64 位 Windows。");
            if (interactive && MessageBox.Show("即将安装 " + Product + " " + version + " 到：\n" + destination
                + "\n\n安装完成后，按说明将生成的配置添加到 Harness。", Product,
                MessageBoxButtons.OKCancel, MessageBoxIcon.Information) != DialogResult.OK)
                return 0;
            if (File.Exists(destination) || Directory.Exists(destination))
                throw new IOException("安装目录已存在。请使用新的目录，或继续使用已有安装：\n" + destination);

            string parent = Path.GetDirectoryName(destination);
            Directory.CreateDirectory(parent);
            staging = Path.Combine(parent, "." + Product + "-setup-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(staging);
            using (var stream = assembly.GetManifestResourceStream("Payload.zip"))
            using (var archive = new ZipArchive(stream, ZipArchiveMode.Read))
            {
                string prefix = staging + Path.DirectorySeparatorChar;
                foreach (var entry in archive.Entries)
                {
                    string target = Path.GetFullPath(Path.Combine(staging, entry.FullName));
                    if (!target.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("包内存在无效路径。");
                    if (entry.Name.Length == 0)
                    {
                        Directory.CreateDirectory(target);
                        continue;
                    }
                    Directory.CreateDirectory(Path.GetDirectoryName(target));
                    using (var input = entry.Open())
                    using (var output = new FileStream(target, FileMode.CreateNew))
                        input.CopyTo(output);
                }
            }
            string node = FindNode();
            string acad = FindAutoCad();
            string language = Directory.Exists(Path.Combine(acad, "UserDataCache", "zh-CN")) ? "zh-CN"
                : Directory.Exists(Path.Combine(acad, "UserDataCache", "en-US")) ? "en-US" : CultureLanguage();
            WriteRegistration(staging, destination, node, acad, language);
            string summary = "安装目录：" + destination
                + "\nNode.js：" + (File.Exists(node) ? node : "未检测到，请安装后填写 node.exe 路径")
                + "\nAutoCAD (2021-2024)：" + (HasAutoCad(acad) ? acad : "未检测到，请安装或手动填写目录")
                + "\n\n请参阅安装目录中的 Install-Guide.md，并使用 harness-registration.yml。";
            File.WriteAllText(Path.Combine(staging, "install-result.txt"), summary, new UTF8Encoding(true));
            Directory.Move(staging, destination);
            staging = null;
            Console.WriteLine(summary);
            if (interactive) MessageBox.Show(summary, Product, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            if (interactive) MessageBox.Show(error.Message, Product, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
        finally
        {
            if (staging != null)
                try { Directory.Delete(staging, true); } catch (IOException) { } catch (UnauthorizedAccessException) { }
        }
    }

    private static string FindNode()
    {
        string fallback = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
        if (File.Exists(fallback)) return fallback;
        foreach (string entry in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator))
        {
            try
            {
                string directory = Environment.ExpandEnvironmentVariables(entry.Trim().Trim('"'));
                if (!Path.IsPathRooted(directory)) continue;
                string path = Path.Combine(directory, "node.exe");
                if (File.Exists(path)) return path;
            }
            catch (ArgumentException) { }
        }
        return fallback;
    }

    private static string FindAutoCad()
    {
        string configured = Environment.GetEnvironmentVariable("DSHCAD_AUTOCAD_DIR");
        if (HasAutoCad(configured)) return configured;
        string autodeskDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Autodesk");
        foreach (string year in new[] { "2024", "2023", "2022", "2021" })
        {
            string candidate = Path.Combine(autodeskDir, "AutoCAD " + year);
            if (HasAutoCad(candidate)) return candidate;
        }
        foreach (string rel in new[] { "R24.3", "R24.2", "R24.1", "R24.0" })
        {
            using (var version = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Autodesk\AutoCAD\" + rel))
            {
                if (version == null) continue;
                foreach (string name in version.GetSubKeyNames())
                    using (var product = version.OpenSubKey(name))
                    {
                        if (product == null) continue;
                        foreach (string key in new[] { "AcadLocation", "InstallLocation" })
                        {
                            string path = product.GetValue(key) as string;
                            if (HasAutoCad(path)) return path;
                        }
                    }
            }
        }
        return Path.Combine(autodeskDir, "AutoCAD 2024");
    }

    private static bool HasAutoCad(string path)
    {
        return !string.IsNullOrWhiteSpace(path) && File.Exists(Path.Combine(path, "accoreconsole.exe"));
    }

    private static string CultureLanguage()
    {
        return System.Globalization.CultureInfo.CurrentUICulture.Name.StartsWith("zh", StringComparison.OrdinalIgnoreCase)
            ? "zh-CN" : "en-US";
    }

    private static string Yaml(string value)
    {
        return "'" + value.Replace("'", "''") + "'";
    }

    private static void WriteRegistration(string staging, string destination, string node, string acad, string language)
    {
        var lines = new[] {
            "- insert:",
            "    - id: mcp-dshcad2024",
            "      name: '@deepseek-ai/dsh-mcp-client'",
            "      config:",
            "        serverName: dshcad2024",
            "        transport: stdio",
            "        command: " + Yaml(node),
            "        args:",
            "          - " + Yaml(Path.Combine(destination, "harness-mcp.mjs")),
            "        env:",
            "          DSHCAD_AUTOCAD_DIR: " + Yaml(acad),
            "          DSHCAD_LANGUAGE: " + Yaml(language),
            "        startupTimeoutMs: 10000",
            "        toolCallTimeoutMs: 80000",
        };
        File.WriteAllLines(Path.Combine(staging, "harness-registration.yml"), lines, new UTF8Encoding(false));
    }
}
