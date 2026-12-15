param(
    [int]$Port = 8080,
    [switch]$OpenBrowser,
    [string]$Path = "",
    # 工程文件夹（v10.6）：默认是本目录下的 projects\
    [string]$ProjectsDir = ""
)

# 兼容 Windows PowerShell 5.1：不用 ?: / ?? 等 PowerShell 7 语法。
$ErrorActionPreference = "Stop"
$RootDir = [System.IO.Path]::GetFullPath($PSScriptRoot)
if ([string]::IsNullOrWhiteSpace($ProjectsDir)) {
    $ProjectsDir = [System.IO.Path]::Combine($RootDir, "projects")
}
$ProjectsDir = [System.IO.Path]::GetFullPath($ProjectsDir)
$TrashDir = [System.IO.Path]::Combine($ProjectsDir, "_deleted")
[void][System.IO.Directory]::CreateDirectory($ProjectsDir)

$MimeTypes = @{
    ".html" = "text/html; charset=utf-8"
    ".htm"  = "text/html; charset=utf-8"
    ".css"  = "text/css; charset=utf-8"
    ".js"   = "text/javascript; charset=utf-8"
    ".mjs"  = "text/javascript; charset=utf-8"
    ".json" = "application/json; charset=utf-8"
    ".glb"  = "model/gltf-binary"
    ".gltf" = "model/gltf+json"
    ".png"  = "image/png"
    ".jpg"  = "image/jpeg"
    ".jpeg" = "image/jpeg"
    ".webp" = "image/webp"
    ".svg"  = "image/svg+xml"
    ".ico"  = "image/x-icon"
    ".wasm" = "application/wasm"
    ".task" = "application/octet-stream"
}
$JsonType = "application/json; charset=utf-8"
$Utf8 = New-Object System.Text.UTF8Encoding($false)
$MaxBody = 64MB

$listener = $null
for ($p = $Port; $p -le ($Port + 15); $p++) {
    try {
        $candidate = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $p)
        $candidate.Start(64)
        $listener = $candidate
        $Port = $p
        break
    } catch {
        if ($candidate) { try { $candidate.Stop() } catch {} }
    }
}

if (-not $listener) {
    Write-Error "Unable to bind any port starting from $Port"
    exit 1
}

$url = "http://127.0.0.1:$Port/$Path"
Write-Host "PoseStudio local server running at $url"
Write-Host "Root: $RootDir"
Write-Host "Projects: $ProjectsDir"
Write-Host "Keep this window open while you work (projects are saved through it). Press Ctrl+C to stop."

if ($OpenBrowser) {
    Start-Process $url
}

function Send-Response {
    param(
        [System.Net.Sockets.NetworkStream]$Stream,
        [int]$StatusCode,
        [string]$StatusText,
        [string]$ContentType,
        [byte[]]$Body,
        [bool]$HeadOnly = $false
    )
    if ($null -eq $Body) { $Body = [byte[]]@() }
    $header = "HTTP/1.1 $StatusCode $StatusText`r`n" +
              "Content-Type: $ContentType`r`n" +
              "Content-Length: $($Body.Length)`r`n" +
              "Cache-Control: no-cache`r`n" +
              "Access-Control-Allow-Origin: *`r`n" +
              "Connection: close`r`n`r`n"
    $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
    $Stream.Write($headerBytes, 0, $headerBytes.Length)
    if (-not $HeadOnly -and $Body.Length -gt 0) {
        $Stream.Write($Body, 0, $Body.Length)
    }
    $Stream.Flush()
}

function Send-Json {
    param([System.Net.Sockets.NetworkStream]$Stream, [int]$StatusCode, [string]$StatusText, [string]$Json)
    Send-Response -Stream $Stream -StatusCode $StatusCode -StatusText $StatusText -ContentType $JsonType -Body $Utf8.GetBytes($Json)
}

function Send-Text {
    param([System.Net.Sockets.NetworkStream]$Stream, [int]$StatusCode, [string]$StatusText, [string]$Text, [bool]$HeadOnly = $false)
    Send-Response -Stream $Stream -StatusCode $StatusCode -StatusText $StatusText -ContentType "text/plain; charset=utf-8" -Body $Utf8.GetBytes($Text) -HeadOnly $HeadOnly
}

# 读一个完整请求：请求行、头、以及 Content-Length 指定长度的正文（直接读字节，不经过会预读的 StreamReader）
function Read-Request {
    param([System.Net.Sockets.NetworkStream]$Stream)
    $buf = New-Object byte[] 65536
    $ms = New-Object System.IO.MemoryStream
    $headerEnd = -1
    while ($headerEnd -lt 0) {
        $n = $Stream.Read($buf, 0, $buf.Length)
        if ($n -le 0) { break }
        $ms.Write($buf, 0, $n)
        # ASCII 解码每字节对应一个字符，下标与字节位置一致
        $headerEnd = [System.Text.Encoding]::ASCII.GetString($ms.GetBuffer(), 0, [int]$ms.Length).IndexOf("`r`n`r`n")
        if ($headerEnd -lt 0 -and $ms.Length -gt 65536) { return $null }
    }
    if ($headerEnd -lt 0) { return $null }
    $all = $ms.ToArray()
    $headText = [System.Text.Encoding]::ASCII.GetString($all, 0, $headerEnd)
    $lines = $headText.Split([string[]]@("`r`n"), [System.StringSplitOptions]::None)
    $contentLength = 0
    for ($i = 1; $i -lt $lines.Length; $i++) {
        $c = $lines[$i].IndexOf(":")
        if ($c -gt 0 -and $lines[$i].Substring(0, $c).Trim().ToLowerInvariant() -eq "content-length") {
            $contentLength = [int64]$lines[$i].Substring($c + 1).Trim()
        }
    }
    if ($contentLength -gt $MaxBody) { return @{ RequestLine = $lines[0]; TooLarge = $true; Body = [byte[]]@() } }
    $body = New-Object System.IO.MemoryStream
    $start = $headerEnd + 4
    if ($all.Length -gt $start) { $body.Write($all, $start, $all.Length - $start) }
    if ($contentLength -gt 0) { $Stream.ReadTimeout = 15000 }
    while ($body.Length -lt $contentLength) {
        $n = $Stream.Read($buf, 0, [int][Math]::Min($buf.Length, $contentLength - $body.Length))
        if ($n -le 0) { break }
        $body.Write($buf, 0, $n)
    }
    return @{ RequestLine = $lines[0]; TooLarge = $false; Body = $body.ToArray(); Complete = ($body.Length -eq $contentLength) }
}

# 先写临时文件再替换，保存中途断电 / 关窗口也不会留下半个文件
function Write-FileAtomic {
    param([string]$Dest, [byte[]]$Bytes)
    $tmp = "$Dest.tmp"
    [System.IO.File]::WriteAllBytes($tmp, $Bytes)
    if ([System.IO.File]::Exists($Dest)) {
        try {
            [System.IO.File]::Replace($tmp, $Dest, [NullString]::Value)  # $null 会被 PowerShell 转成空字符串
        } catch {
            # 杀毒软件 / 索引服务短暂占用文件时 Replace 会失败：退回覆盖复制
            [System.IO.File]::Copy($tmp, $Dest, $true)
            [System.IO.File]::Delete($tmp)
        }
    } else {
        [System.IO.File]::Move($tmp, $Dest)
    }
}

function Json-String {
    param([string]$s)
    return '"' + $s.Replace('\', '\\').Replace('"', '\"') + '"'
}

# /api/ping, /api/projects, /api/projects/<id>/(meta|data), DELETE /api/projects/<id>
function Handle-Api {
    param([System.Net.Sockets.NetworkStream]$Stream, [string]$Method, [string]$ReqPath, [string]$Query, $Req)
    if ($ReqPath -eq "/api/ping") {
        Send-Json $Stream 200 "OK" ('{"ok":true,"server":"server.ps1","dir":' + (Json-String $ProjectsDir) + '}')
        return
    }
    if ($ReqPath -eq "/api/projects" -and $Method -eq "GET") {
        $ms = New-Object System.IO.MemoryStream
        $ms.WriteByte(91) # [
        $first = $true
        foreach ($f in [System.IO.Directory]::GetFiles($ProjectsDir, "*.meta.json")) {
            try { $bytes = [System.IO.File]::ReadAllBytes($f) } catch { continue }
            if ($bytes.Length -eq 0) { continue }
            if (-not $first) { $ms.WriteByte(44) } # ,
            $ms.Write($bytes, 0, $bytes.Length)
            $first = $false
        }
        $ms.WriteByte(93) # ]
        Send-Response -Stream $Stream -StatusCode 200 -StatusText "OK" -ContentType $JsonType -Body $ms.ToArray()
        return
    }
    $m = [regex]::Match($ReqPath, '^/api/projects/(p_[a-z0-9_]{1,64})(?:/(meta|data))?$')
    if (-not $m.Success) {
        Send-Json $Stream 404 "Not Found" '{"ok":false,"error":"unknown api"}'
        return
    }
    $id = $m.Groups[1].Value
    $part = $m.Groups[2].Value
    $metaFile = [System.IO.Path]::Combine($ProjectsDir, "$id.meta.json")
    $dataFile = [System.IO.Path]::Combine($ProjectsDir, "$id.posestudio.json")

    if ($Method -eq "DELETE" -and $part -eq "") {
        # 默认移到 projects\_deleted\（误删可以找回）；?purge=1 才真正删除（自检用）
        $purge = $Query -match '(^|&)purge=1(&|$)'
        foreach ($f in @($dataFile, $metaFile)) {
            if (-not [System.IO.File]::Exists($f)) { continue }
            if ($purge) {
                [System.IO.File]::Delete($f)
            } else {
                [void][System.IO.Directory]::CreateDirectory($TrashDir)
                $dest = [System.IO.Path]::Combine($TrashDir, [System.IO.Path]::GetFileName($f))
                if ([System.IO.File]::Exists($dest)) { [System.IO.File]::Delete($dest) }
                [System.IO.File]::Move($f, $dest)
            }
        }
        Send-Json $Stream 200 "OK" '{"ok":true}'
        return
    }
    if ($part -eq "") {
        Send-Json $Stream 405 "Method Not Allowed" '{"ok":false}'
        return
    }
    $file = $dataFile
    if ($part -eq "meta") { $file = $metaFile }
    if ($Method -eq "GET") {
        if ([System.IO.File]::Exists($file)) {
            Send-Response -Stream $Stream -StatusCode 200 -StatusText "OK" -ContentType $JsonType -Body ([System.IO.File]::ReadAllBytes($file))
        } else {
            Send-Json $Stream 404 "Not Found" '{"ok":false,"error":"not found"}'
        }
        return
    }
    if ($Method -eq "PUT" -or $Method -eq "POST") {
        if ($Req.TooLarge) { Send-Json $Stream 413 "Payload Too Large" '{"ok":false,"error":"too large"}'; return }
        if (-not $Req.Complete -or $Req.Body.Length -lt 2) { Send-Json $Stream 400 "Bad Request" '{"ok":false,"error":"incomplete body"}'; return }
        $first = $Req.Body[0]
        if ($first -ne 123) { Send-Json $Stream 400 "Bad Request" '{"ok":false,"error":"not a json object"}'; return } # {
        Write-FileAtomic -Dest $file -Bytes $Req.Body
        Send-Json $Stream 200 "OK" ('{"ok":true,"bytes":' + $Req.Body.Length + '}')
        return
    }
    Send-Json $Stream 405 "Method Not Allowed" '{"ok":false}'
}

try {
    while ($true) {
        $client = $listener.AcceptTcpClient()
        try {
            $stream = $client.GetStream()
            $stream.ReadTimeout = 400
            $req = Read-Request -Stream $stream
            if ($null -eq $req -or [string]::IsNullOrWhiteSpace($req.RequestLine)) {
                $client.Close()
                continue
            }
            $parts = $req.RequestLine.Split(" ")
            $method = "GET"
            if ($parts.Length -ge 1) { $method = $parts[0].ToUpperInvariant() }
            $rawTarget = "/"
            if ($parts.Length -ge 2) { $rawTarget = $parts[1] }
            $qIdx = $rawTarget.IndexOf("?")
            $reqPath = $rawTarget
            $query = ""
            if ($qIdx -ge 0) {
                $reqPath = $rawTarget.Substring(0, $qIdx)
                $query = $rawTarget.Substring($qIdx + 1)
            }
            $reqPath = [System.Uri]::UnescapeDataString($reqPath)
            if ($reqPath -eq "/") { $reqPath = "/index.html" }

            if ($reqPath.StartsWith("/api/")) {
                try {
                    Handle-Api -Stream $stream -Method $method -ReqPath $reqPath -Query $query -Req $req
                } catch {
                    Send-Json $stream 500 "Internal Server Error" ('{"ok":false,"error":' + (Json-String $_.Exception.Message) + '}')
                }
                continue
            }

            $relPath = $reqPath.TrimStart("/").Replace("/", [System.IO.Path]::DirectorySeparatorChar)
            $fullPath = [System.IO.Path]::GetFullPath([System.IO.Path]::Combine($RootDir, $relPath))

            if (-not $fullPath.StartsWith($RootDir, [System.StringComparison]::OrdinalIgnoreCase)) {
                Send-Text $stream 403 "Forbidden" "403 Forbidden" ($method -eq "HEAD")
            } elseif ([System.IO.File]::Exists($fullPath)) {
                $ext = [System.IO.Path]::GetExtension($fullPath).ToLowerInvariant()
                $mime = "application/octet-stream"
                if ($MimeTypes.ContainsKey($ext)) { $mime = $MimeTypes[$ext] }
                $bytes = [System.IO.File]::ReadAllBytes($fullPath)
                Send-Response -Stream $stream -StatusCode 200 -StatusText "OK" -ContentType $mime -Body $bytes -HeadOnly ($method -eq "HEAD")
            } else {
                Send-Text $stream 404 "Not Found" "404 Not Found" ($method -eq "HEAD")
            }
        } catch {
            # Ignore per-connection socket resets
        } finally {
            try { $client.Close() } catch {}
        }
    }
} finally {
    $listener.Stop()
}
