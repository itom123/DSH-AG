// Small, offline bridge for the official DSH text-to-speech provider interface.
// No shell, microphone, speaker, files, network, commands or user text in argv.
// A length-prefixed UTF-8 frame holds the voice name, LF and literal text.
// The client owns playback and cancellation. System.Speech only produces PCM.
using System;
using System.IO;
using System.Text;
using System.Speech.AudioFormat;
using System.Speech.Synthesis;

static class WindowsSpeech
{
    const int Limit = 1600;

    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.InputEncoding = new UTF8Encoding(false, true);
            using (var engine = new SpeechSynthesizer())
            {
                if (args.Length == 1 && args[0] == "--voices")
                {
                    foreach (var installed in engine.GetInstalledVoices())
                    {
                        if (!installed.Enabled) continue;
                        var voice = installed.VoiceInfo;
                        if (voice.Name.IndexOfAny(new[] { '\t', '\r', '\n' }) < 0)
                            Console.WriteLine(voice.Culture.Name + "\t" + voice.Name);
                    }
                    return 0;
                }
                if (args.Length != 0) return 2;
                string message;
                using (var reader = new BinaryReader(Console.OpenStandardInput()))
                {
                    int size = reader.ReadInt32();
                    if (size < 3 || size > 4 * (Limit + 256)) return 2;
                    var frame = reader.ReadBytes(size);
                    if (frame.Length != size) return 2;
                    message = new UTF8Encoding(false, true).GetString(frame);
                }
                var split = message.IndexOf('\n');
                if (split < 1 || split > 254) return 2;
                var name = message.Substring(0, split);
                var text = message.Substring(split + 1);
                if (text.Length > Limit || String.IsNullOrWhiteSpace(text)) return 2;
                engine.SetOutputToNull();
                engine.SelectVoice(name);
                if (engine.Voice.Name != name) return 3;
                using (var output = new MemoryStream())
                {
                    // SAPI requires a seekable output, even for raw samples.
                    engine.SetOutputToAudioStream(output, new SpeechAudioFormatInfo(
                        24000, AudioBitsPerSample.Sixteen, AudioChannel.Mono));
                    engine.Speak(new Prompt(text, SynthesisTextFormat.Text));
                    engine.SetOutputToNull();
                    if (output.Length == 0 || output.Length > 64000000) return 4;
                    output.Position = 0;
                    using (var pipe = Console.OpenStandardOutput()) output.CopyTo(pipe);
                }
                return 0;
            }
        }
        catch (Exception)
        {
            // Do not log text, paths or other machine details.
            return 1;
        }
    }
}
