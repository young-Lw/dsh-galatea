using System;
using System.Diagnostics;
using System.IO;
using System.Threading.Tasks;

internal static class BrowserShareLauncher
{
    private const string Origin = "chrome-extension://hfibhgkjffinijkhejdpjbbpgfgdlkjd/";

    // Chromium starts this program with binary pipes on stdin and stdout.
    // Only the known browser origin is forwarded to the fixed local host.
    private static int Main(string[] args)
    {
        if (args.Length == 0 || (args[0] != Origin && args[0] + "/" != Origin)) return 2;
        try
        {
            string directory = AppDomain.CurrentDomain.BaseDirectory;
            string executable = File.ReadAllText(Path.Combine(directory, "node-path.txt")).Trim();
            if (!Path.IsPathRooted(executable) || !String.Equals(Path.GetFileName(executable), "node.exe", StringComparison.OrdinalIgnoreCase)) return 2;
            string script = Path.Combine(directory, "host.mjs");
            var options = new ProcessStartInfo(executable, "\"" + script + "\" \"" + Origin + "\"");
            options.WorkingDirectory = directory;
            options.UseShellExecute = false;
            options.CreateNoWindow = true;
            options.RedirectStandardInput = true;
            options.RedirectStandardOutput = true;
            options.RedirectStandardError = true;
            options.EnvironmentVariables.Remove("NODE_OPTIONS");
            options.EnvironmentVariables.Remove("NODE_PATH");
            using (Process child = Process.Start(options))
            {
                CopyInput(Console.OpenStandardInput(), child.StandardInput.BaseStream);
                Stream output = Console.OpenStandardOutput();
                Task copyOutput = child.StandardOutput.BaseStream.CopyToAsync(output);
                child.StandardError.BaseStream.CopyToAsync(Stream.Null);
                if (!child.WaitForExit(8000))
                {
                    child.Kill();
                    return 3;
                }
                if (!copyOutput.Wait(1500)) return 3;
                output.Flush();
                return child.ExitCode;
            }
        }
        catch
        {
            return 2;
        }
    }

    private static async void CopyInput(Stream input, Stream destination)
    {
        try
        {
            var buffer = new byte[8192];
            int size;
            while ((size = await input.ReadAsync(buffer, 0, buffer.Length)) != 0)
            {
                await destination.WriteAsync(buffer, 0, size);
                await destination.FlushAsync();
            }
            destination.Close();
        }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
    }
}
