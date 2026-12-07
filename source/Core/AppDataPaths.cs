namespace Lantoss.Core;

/// <summary>Keeps existing device identity, paired keys, history and sync grants through the rename.</summary>
public static class AppDataPaths
{
    public static string DefaultRoot(string localApplicationData)
    {
        string hopo = Path.Combine(localApplicationData, "hopo");
        string current = Path.Combine(localApplicationData, "Lantoss");
        string legacy = Path.Combine(localApplicationData, "FlowShare");
        static bool HasMetadata(string root) => File.Exists(Path.Combine(root, "metadata.json")) || File.Exists(Path.Combine(root, "metadata.json.bak"));
        // Reuse the entire legacy store in place; copying only metadata would lose sync-state
        // and could let two app versions independently overwrite a shared identity's state.
        // A new installation uses "hopo"; a store from before a rename (Lantoss, FlowShare) keeps being used where it is, so hopo Users and hopo Admin share one identity.
        return HasMetadata(hopo) ? hopo : HasMetadata(current) ? current : HasMetadata(legacy) ? legacy : hopo;
    }
}
