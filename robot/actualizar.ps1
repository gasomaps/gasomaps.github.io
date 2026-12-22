# Robot: downloads the Ministry's prices and saves a compact copy for the app.
# Kept ASCII-only so Windows PowerShell 5.1 and pwsh 7 both read it correctly.
param(
  [string]$Salida = "$PSScriptRoot/../web/datos/precios.json",
  # Copy already published; used when the Ministry is down.
  [string]$CopiaPublicada = '',
  # First our relay in Frankfurt (see puente/): the Ministry does not answer GitHub directly.
  [string[]]$Fuentes = @(
    # The relay keeps each address for 15 minutes; one that changes every 10 always brings new prices.
    "https://gasomaps-puente.vercel.app/api/precios?t=$([Math]::Floor([DateTimeOffset]::UtcNow.ToUnixTimeSeconds() / 600))",
    'https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/',
    'https://sedeaplicaciones.minetur.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/'
  ),
  [int]$Intentos = 2,
  [int]$Pausa = 15,
  [int]$MinimoEstaciones = 9000
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$inv = [Globalization.CultureInfo]::InvariantCulture
$utf8 = New-Object System.Text.UTF8Encoding($false)
$kRotulo = 'R' + [char]0xF3 + 'tulo'
$kDireccion = 'Direcci' + [char]0xF3 + 'n'

# posiciones.json: stations the Ministry places in the wrong spot, checked against OpenStreetMap and CartoCiudad.
#   id: [wrong lat, wrong lon, right lat, right lon]   moved
#   id: [lat, lon, 1 or 2]                             could not be confirmed (2 = probably far away)
# Applied only while the Ministry keeps the same point, so its own fixes win.
$Correcciones = @{}
$rutaPos = Join-Path $PSScriptRoot 'posiciones.json'
if (Test-Path $rutaPos) {
  foreach ($p in ([IO.File]::ReadAllText($rutaPos) | ConvertFrom-Json).PSObject.Properties) { $Correcciones[[int]$p.Name] = $p.Value }
}
# Less common fuels: short key used by the app -> name in the official data.
$Otros = [ordered]@{
  dr  = "Precio Di$([char]0xE9)sel Renovable"; gr = 'Precio Gasolina Renovable'; p95 = 'Precio Gasolina 95 E5 Premium'
  e10 = 'Precio Gasolina 95 E10'; e25 = 'Precio Gasolina 95 E25'; e85 = 'Precio Gasolina 95 E85'; e98 = 'Precio Gasolina 98 E10'
  bd  = 'Precio Biodiesel'; bet = 'Precio Bioetanol'; glp = "Precio Gases licuados del petr$([char]0xF3)leo"
  gnc = 'Precio Gas Natural Comprimido'; gnl = 'Precio Gas Natural Licuado'
  bgc = 'Precio Biogas Natural Comprimido'; bgl = 'Precio Biogas Natural Licuado'
  h2  = 'Precio Hidrogeno'; gob = 'Precio Gasoleo B'; adb = 'Precio Adblue'
}
function ConvertTo-Numero($texto) {
  $n = 0.0
  $limpio = ([string]$texto).Trim().Replace(',', '.')
  if ([double]::TryParse($limpio, [Globalization.NumberStyles]::Float, $inv, [ref]$n)) { return $n }
  return 0.0
}

function Get-Texto([string]$url) {
  $tmp = [IO.Path]::GetTempFileName()
  try {
    Invoke-WebRequest -Uri $url -OutFile $tmp -UseBasicParsing -TimeoutSec 45 -Headers @{ Accept = 'application/json' }
    $bytes = [IO.File]::ReadAllBytes($tmp)
    # The Frankfurt relay sends the data gzipped (first bytes 1F 8B).
    if ($bytes.Length -gt 2 -and $bytes[0] -eq 0x1F -and $bytes[1] -eq 0x8B) {
      $gz = New-Object IO.Compression.GZipStream((New-Object IO.MemoryStream(, $bytes)), [IO.Compression.CompressionMode]::Decompress)
      $sr = New-Object IO.StreamReader($gz, [Text.Encoding]::UTF8)
      try { return $sr.ReadToEnd() } finally { $sr.Dispose() }
    }
    return [Text.Encoding]::UTF8.GetString($bytes).TrimStart([char]0xFEFF)
  } finally { Remove-Item $tmp -Force -ErrorAction SilentlyContinue }
}

function Convert-Datos([string]$texto) {
  $datos = $texto | ConvertFrom-Json
  if ($datos.ResultadoConsulta -ne 'OK') { throw "El Ministerio responde: $($datos.ResultadoConsulta)" }
  if (-not $datos.Fecha) { throw 'Los datos no traen fecha' }
  $filas = New-Object System.Collections.Generic.List[object]
  foreach ($e in $datos.ListaEESSPrecio) {
    if ($e.'Tipo Venta' -ne 'P') { continue }          # P = open to the general public
    $lat = ConvertTo-Numero $e.Latitud
    $lon = ConvertTo-Numero $e.'Longitud (WGS84)'
    $dudosa = 0
    $c = $Correcciones[[int]$e.IDEESS]
    if ($c -and [Math]::Abs($lat - $c[0]) -lt 0.001 -and [Math]::Abs($lon - $c[1]) -lt 0.001) {
      if ($c.Count -eq 4) { $lat = $c[2]; $lon = $c[3] } else { $dudosa = [int]$c[2] }
    }
    if ($lat -lt 27 -or $lat -gt 44.5 -or $lon -lt -18.5 -or $lon -gt 4.6) { continue }
    $precios = foreach ($c in 'Precio Gasolina 95 E5', 'Precio Gasolina 98 E5', 'Precio Gasoleo A', 'Precio Gasoleo Premium') {
      $p = ConvertTo-Numero $e.$c
      if ($p -ge 0.4 -and $p -le 5) { $p } else { 0 }
    }
    if (($precios | Measure-Object -Sum).Sum -eq 0) { continue }
    $extra = foreach ($k in $Otros.Keys) {
      $bruto = $e.($Otros[$k])
      if ($bruto) { $p = ConvertTo-Numero $bruto; if ($p -ge 0.2 -and $p -le 40) { "${k}:$($p.ToString($inv))" } }
    }
    $filas.Add(@(
      [int]$e.IDEESS, ([string]$e.$kRotulo).Trim(), ([string]$e.$kDireccion).Trim(), ([string]$e.Municipio).Trim(),
      [string]$e.IDProvincia, [Math]::Round($lat, 5), [Math]::Round($lon, 5), ([string]$e.Horario).Trim(),
      $precios[0], $precios[1], $precios[2], $precios[3], $(if ($e.Localidad -and $e.Localidad -ne $e.Municipio) { ([string]$e.Localidad).Trim() } else { '' }), $dudosa, ($extra -join ';')
    ))
  }
  # A half-empty answer must never replace a good copy.
  if ($filas.Count -lt $MinimoEstaciones) { throw "Solo llegan $($filas.Count) gasolineras; se descarta" }
  $salida = [ordered]@{
    fecha       = [string]$datos.Fecha
    descargado  = [DateTime]::UtcNow.ToString('yyyy-MM-ddTHH:mm:ssZ', $inv)
    campos      = 'id,rotulo,direccion,municipio,provincia,lat,lon,horario,g95,g98,diesel,dieselplus,localidad,dudosa,otros'
    estaciones  = $filas.ToArray()
  }
  return (ConvertTo-Json -InputObject $salida -Depth 4 -Compress)
}

function Save-Copia([string]$json) {
  $ruta = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Salida)
  New-Item -ItemType Directory -Force -Path (Split-Path $ruta) | Out-Null
  [IO.File]::WriteAllText($ruta, $json, $utf8)
  Write-Host "Guardado: $([Math]::Round($json.Length / 1MB, 2)) MB"
}

for ($i = 1; $i -le $Intentos; $i++) {
  foreach ($url in $Fuentes) {
    try {
      $json = Convert-Datos (Get-Texto $url)
      Save-Copia $json
      Write-Host "OK: precios nuevos de $url"
      exit 0
    } catch { Write-Host "Fallo (intento $i) $url -> $($_.Exception.Message)" }
  }
  if ($i -lt $Intentos) { Start-Sleep -Seconds $Pausa }
}

Write-Host 'El Ministerio no responde. Se mantiene la ultima copia guardada.'
if ($CopiaPublicada) {
  try {
    $json = Get-Texto $CopiaPublicada
    if (($json | ConvertFrom-Json).estaciones.Count -lt $MinimoEstaciones) { throw 'copia publicada incompleta' }
    Save-Copia $json
    Write-Host 'OK: se conserva la copia publicada'
    exit 0
  } catch {
    $codigo = 0
    if ($_.Exception.Response) { $codigo = [int]$_.Exception.Response.StatusCode }
    # 404 = nothing published yet, so the copy that ships with the code is the newest one.
    if ($codigo -ne 404) { Write-Host "Copia publicada ilegible: $($_.Exception.Message)"; exit 1 }
  }
}
if (Test-Path $Salida) { Write-Host 'OK: se usa la copia incluida en el proyecto'; exit 0 }
exit 1
