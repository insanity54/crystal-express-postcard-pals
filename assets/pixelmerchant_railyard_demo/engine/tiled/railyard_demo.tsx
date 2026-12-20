<?xml version="1.0" encoding="UTF-8"?>
<tileset version="1.10" tiledversion="1.10.2" name="railyard_demo" tilewidth="16" tileheight="16" tilecount="80" columns="16">
 <properties>
  <property name="pack" value="RAILYARD free demo (pixelmerchant)" />
  <property name="mask_bits" value="N1 E2 S4 W8" />
  <property name="track_data" value="../../data/track.json" />
 </properties>
 <image source="ry_tiles_16_demo.png" width="256" height="80" />
 <tile id="0" type="straight">
  <properties>
   <property name="conn" type="int" value="5" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="straight" />
   <property name="name" value="ry_track_straight_ns_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="n-s" />
   <property name="signal" type="bool" value="false" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="2" type="straight">
  <properties>
   <property name="conn" type="int" value="10" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="straight" />
   <property name="name" value="ry_track_straight_ew_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="e-w" />
   <property name="signal" type="bool" value="false" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="4" type="curve">
  <properties>
   <property name="conn" type="int" value="3" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="curve" />
   <property name="name" value="ry_track_curve_ne_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="n-e" />
   <property name="signal" type="bool" value="false" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="5" type="curve">
  <properties>
   <property name="conn" type="int" value="6" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="curve" />
   <property name="name" value="ry_track_curve_es_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="e-s" />
   <property name="signal" type="bool" value="false" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="6" type="curve">
  <properties>
   <property name="conn" type="int" value="12" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="curve" />
   <property name="name" value="ry_track_curve_sw_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="s-w" />
   <property name="signal" type="bool" value="false" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="7" type="curve">
  <properties>
   <property name="conn" type="int" value="9" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="curve" />
   <property name="name" value="ry_track_curve_nw_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="n-w" />
   <property name="signal" type="bool" value="false" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="9" type="end">
  <properties>
   <property name="conn" type="int" value="1" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="end" />
   <property name="name" value="ry_track_end_n_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="n-x" />
   <property name="signal" type="bool" value="false" />
   <property name="stop_px" type="float" value="12.0" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="10" type="buffer" probability="0">
  <properties>
   <property name="conn" type="int" value="1" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="buffer" />
   <property name="name" value="ry_track_buffer_n_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="n-x" />
   <property name="signal" type="bool" value="false" />
   <property name="stop_px" type="float" value="7.0" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="11" type="end">
  <properties>
   <property name="conn" type="int" value="2" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="end" />
   <property name="name" value="ry_track_end_e_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="e-x" />
   <property name="signal" type="bool" value="false" />
   <property name="stop_px" type="float" value="12.0" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="12" type="buffer" probability="0">
  <properties>
   <property name="conn" type="int" value="2" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="buffer" />
   <property name="name" value="ry_track_buffer_e_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="e-x" />
   <property name="signal" type="bool" value="false" />
   <property name="stop_px" type="float" value="7.0" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="13" type="end">
  <properties>
   <property name="conn" type="int" value="4" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="end" />
   <property name="name" value="ry_track_end_s_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="s-x" />
   <property name="signal" type="bool" value="false" />
   <property name="stop_px" type="float" value="12.0" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="14" type="buffer" probability="0">
  <properties>
   <property name="conn" type="int" value="4" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="buffer" />
   <property name="name" value="ry_track_buffer_s_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="s-x" />
   <property name="signal" type="bool" value="false" />
   <property name="stop_px" type="float" value="7.0" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="15" type="end">
  <properties>
   <property name="conn" type="int" value="8" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="end" />
   <property name="name" value="ry_track_end_w_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="w-x" />
   <property name="signal" type="bool" value="false" />
   <property name="stop_px" type="float" value="12.0" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="16" type="buffer" probability="0">
  <properties>
   <property name="conn" type="int" value="8" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="buffer" />
   <property name="name" value="ry_track_buffer_w_16" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="w-x" />
   <property name="signal" type="bool" value="false" />
   <property name="stop_px" type="float" value="7.0" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="57" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="1" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_ne_tl_16" />
   <property name="part" value="tl" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_ne_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="58" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="0" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_ne_tr_16" />
   <property name="part" value="tr" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_ne_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="59" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="0" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_ne_bl_16" />
   <property name="part" value="bl" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_ne_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="60" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="2" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_ne_br_16" />
   <property name="part" value="br" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_ne_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="61" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="0" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_es_tl_16" />
   <property name="part" value="tl" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_es_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="62" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="2" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_es_tr_16" />
   <property name="part" value="tr" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_es_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="63" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="4" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_es_bl_16" />
   <property name="part" value="bl" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_es_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="64" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="0" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_es_br_16" />
   <property name="part" value="br" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_es_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="65" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="8" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_sw_tl_16" />
   <property name="part" value="tl" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_sw_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="66" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="0" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_sw_tr_16" />
   <property name="part" value="tr" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_sw_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="67" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="0" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_sw_bl_16" />
   <property name="part" value="bl" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_sw_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="68" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="4" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_sw_br_16" />
   <property name="part" value="br" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_sw_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="69" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="0" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_nw_tl_16" />
   <property name="part" value="tl" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_nw_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="70" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="1" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_nw_tr_16" />
   <property name="part" value="tr" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_nw_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="71" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="8" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_nw_bl_16" />
   <property name="part" value="bl" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_nw_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <tile id="72" type="bigcurve">
  <properties>
   <property name="conn" type="int" value="0" />
   <property name="frame" type="int" value="0" />
   <property name="kind" value="bigcurve" />
   <property name="name" value="ry_track_bigcurve_nw_br_16" />
   <property name="part" value="br" />
   <property name="platform" type="bool" value="false" />
   <property name="routes" value="" />
   <property name="signal" type="bool" value="false" />
   <property name="stamp" value="ry_track_bigcurve_nw_32" />
   <property name="switch_set" type="int" value="-1" />
  </properties>
 </tile>
 <wangsets>
  <wangset name="rail" type="edge" tile="0">
   <wangcolor name="rail" color="#8a8f9c" tile="0" probability="1" />
   <wangtile tileid="9" wangid="1,0,0,0,0,0,0,0" />
   <wangtile tileid="10" wangid="1,0,0,0,0,0,0,0" />
   <wangtile tileid="11" wangid="0,0,1,0,0,0,0,0" />
   <wangtile tileid="12" wangid="0,0,1,0,0,0,0,0" />
   <wangtile tileid="4" wangid="1,0,1,0,0,0,0,0" />
   <wangtile tileid="13" wangid="0,0,0,0,1,0,0,0" />
   <wangtile tileid="14" wangid="0,0,0,0,1,0,0,0" />
   <wangtile tileid="0" wangid="1,0,0,0,1,0,0,0" />
   <wangtile tileid="5" wangid="0,0,1,0,1,0,0,0" />
   <wangtile tileid="15" wangid="0,0,0,0,0,0,1,0" />
   <wangtile tileid="16" wangid="0,0,0,0,0,0,1,0" />
   <wangtile tileid="7" wangid="1,0,0,0,0,0,1,0" />
   <wangtile tileid="2" wangid="0,0,1,0,0,0,1,0" />
   <wangtile tileid="6" wangid="0,0,0,0,1,0,1,0" />
  </wangset>
 </wangsets>
</tileset>
