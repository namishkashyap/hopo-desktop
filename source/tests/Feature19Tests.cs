using System.Diagnostics;
using System.Net;
using System.Net.Http.Json;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using Lantoss.Core;
using Lantoss.Networking;

internal static partial class Program
{
    private static async Task LocalAddressCasesAsync()
    {
        string key = new('A', 64);
        DateTime now = DateTime.UtcNow;
        IPAddress address = IPAddress.Parse("192.168.1.10"), other = IPAddress.Parse("192.168.1.20");
        LocalNameClaim one = new(address, key), two = new(other, new string('B', 64));
        for (int tick = 0; tick < 30; tick++)
        {
            DateTime time = now.AddMilliseconds(tick * 250);
            // Deliver both sides' actual encoded DNS probes/announcements in a simultaneous startup.
            NameAction[] first = one.Tick(time), second = two.Tick(time);
            foreach (NameAction action in first)
                _ = two.Observe(LocalDns.Parse(action.Probe ? LocalDns.Probe(action.Host, address) : LocalDns.Answer([action.Host], address, action.Ttl)), time);
            foreach (NameAction action in second)
                _ = one.Observe(LocalDns.Parse(action.Probe ? LocalDns.Probe(action.Host, other) : LocalDns.Answer([action.Host], other, action.Ttl)), time);
        }
        Check(one.Ready && two.Ready && one.OwnsAlias != two.OwnsAlias, "Two simultaneous PCs claim unique device names and exactly one shared no-port hostname");
        LocalNameClaim owner = one.OwnsAlias ? one : two, waiting = one.OwnsAlias ? two : one;
        IPAddress ownerAddress = one.OwnsAlias ? address : other;
        DateTime stopped = now.AddSeconds(8);
        _ = waiting.Observe(LocalDns.Parse(LocalDns.Answer([LocalNameClaim.SharedHost], ownerAddress, 0)), stopped);
        for (int i = 1; i < 9; i++)
            waiting.Tick(stopped.AddMilliseconds(250 * i));
        Check(waiting.OwnsAlias, "A waiting PC automatically takes the shared hostname after the owner sends its goodbye");
        LocalNameClaim occupied = new(address, key);
        _ = occupied.Observe(LocalDns.Parse(LocalDns.Answer([LocalNameClaim.SharedHost], other, 30)), now);
        for (int i = 0; i < 10; i++)
            occupied.Tick(now.AddMilliseconds(i * 250));
        Check(occupied.Ready && !occupied.OwnsAlias, "An existing local alias is respected while this PC's unique address remains available");
        string previousName = occupied.Host;
        _ = occupied.Observe(LocalDns.Parse(LocalDns.Answer([previousName], other)), now.AddSeconds(3));
        Check(occupied.Host != previousName && !occupied.Ready, "A duplicate device hostname is renamed and re-probed instead of claimed twice");
        byte[] answer = LocalDns.Answer([LocalNameClaim.SharedHost, LocalNameClaim.DeviceHost(key)], address, negativeIpv6: true);
        Check(LocalDns.Parse(answer).Addresses.Length == 2 && LocalDns.Parse(answer).Addresses.All(a => a.Address.Equals(address)), "DNS wire responses advertise the actual interface address and include IPv6 negative records");
        byte[] loop = new byte[18];
        loop[5] = 1;
        loop[12] = 0xc0;
        loop[13] = 12;
        bool invalid = false;
        try
        {
            LocalDns.Parse(loop);
        }
        catch (InvalidDataException) { invalid = true; }
        Check(invalid, "Cyclic DNS name compression is rejected with bounded parsing");
        Check(LocalNameClaim.DeviceUrlAllowed("http://" + LocalNameClaim.DeviceHost(key), key) && !LocalNameClaim.DeviceUrlAllowed("http://attacker.invalid", key) && LocalNameClaim.DeviceUrlAllowed("http://" + LocalNameClaim.DeviceHost(key) + ":48586", key) && !LocalNameClaim.DeviceUrlAllowed("http://" + LocalNameClaim.DeviceHost(key) + "/path", key), "Discovered browser links accept only that device's local hostname, with or without its browser port");
        bool Claimed(string host) => host.Equals(LocalNameClaim.SharedHost, StringComparison.OrdinalIgnoreCase);
        Check(LocalBrowserAccess.HostAllowed("http://192.168.1.10", "SHARE-WOLLVO.LOCAL.", 80, Claimed)
            && !LocalBrowserAccess.HostAllowed("http://192.168.1.10", "attacker.invalid", 80, Claimed)
            && !LocalBrowserAccess.HostAllowed("http://192.168.1.10", LocalNameClaim.SharedHost, 1234, Claimed), "Friendly-host access remains an explicit name and listening-port allowlist");
        Check(LocalBrowserAccess.SameOrigin("http://share-wollvo.local", "share-wollvo.local", 80, "same-origin")
            && !LocalBrowserAccess.SameOrigin("http://attacker.invalid", "share-wollvo.local", 80, "same-origin")
            && !LocalBrowserAccess.SameOrigin("http://share-wollvo.local/path", "share-wollvo.local", 80, "same-origin")
            && !LocalBrowserAccess.SameOrigin("http://share-wollvo.local", "share-wollvo.local", 80, "cross-site"), "Local names preserve exact-origin protection against cross-site writes");
        Peer? discovered = MdnsDiscovery.ParseAnnouncement(MdnsDiscovery.BuildAnnouncement(address, key, "Family PC", 48585, browserUrl: "http://" + LocalNameClaim.DeviceHost(key)), address);
        Check(discovered?.BrowserUrl == "http://" + LocalNameClaim.DeviceHost(key), "Nearby-PC discovery carries the validated browser address for the PC picker");
        // Real UDP request/response on an isolated group/port: never advertise production DNS names on UDP 5353.
        using UdpClient reserve = new(new IPEndPoint(IPAddress.Loopback, 0));
        int isolatedPort = ((IPEndPoint)reserve.Client.LocalEndPoint!).Port;
        reserve.Close();
        using LocalNameService service = new(Loopback, key, new IPEndPoint(IPAddress.Parse("239.255.45.19"), isolatedPort));
        service.Start();
        await Wait(() => service.Url == "http://share-wollvo.local", 8);
        using UdpClient client = new(new IPEndPoint(IPAddress.Loopback, 0));
        byte[] query = LocalDns.Probe(LocalNameClaim.SharedHost, IPAddress.Loopback);
        query[0] = 0x12;
        query[1] = 0x34;
        await client.SendAsync(query, new IPEndPoint(IPAddress.Loopback, isolatedPort));
        UdpReceiveResult received = await client.ReceiveAsync().WaitAsync(TimeSpan.FromSeconds(4));
        LocalDnsMessage reply = LocalDns.Parse(received.Buffer);
        Check(reply.Id == 0x1234 && reply.Response && reply.Addresses.Any(a => a.Name == LocalNameClaim.SharedHost && a.Address.Equals(IPAddress.Loopback)), "The actual responder answers local-computer unicast DNS requests with the correct transaction and address");
    }
}
