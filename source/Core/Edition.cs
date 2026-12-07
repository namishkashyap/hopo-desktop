namespace Lantoss.Core;

/// <summary>What this build includes. hopo Pro has every feature; the free edition (the public hopo-desktop repo) has fewer features and the limits below.</summary>
public static class Edition
{
    public static readonly bool Pro = false;
    public const int MaxPairedDevices = 3;
    public const int HistoryDays = 30;
    public const int MaxPhoneFiles = 20;
    public const string ProFeatures = "hopo Pro adds shared folders, two-way folder sync, Text & links, drop folders and Always accept, unlimited devices and full history with export.";
}
