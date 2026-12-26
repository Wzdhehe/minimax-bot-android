// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';
import 'package:dsh_app/bunny/plugin_compat/device_approval.dart';
import 'package:dsh_app/bunny/plugin_compat/mcp_page.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';

void main(){
  testWidgets('calendar permission is distinct from connector opt-in and revoke',(t)async{
    const channel=MethodChannel('minimax/bot-settings');
    final messenger=TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    var allowed=false, generation='';
    messenger.setMockMethodCallHandler(channel,(call)async{
      final Map args=call.arguments;
      if(args['op']!='list'){
        expect(args['owner'],'local');
        expect(args['generation'],generation);
        switch(args['op']){
          case 'calendarPermission':allowed=true;
          case 'calendarEnable':generation='gen1';
          case 'calendarDisable':generation='';
        }
      }
      return {'owner':'local','services':[],'calendar':{'granted':allowed,'generation':generation}};
    });
    addTearDown(()=>messenger.setMockMethodCallHandler(channel,null));
    await t.pumpWidget(MaterialApp(home:Scaffold(body:MobileMcpPage(admin:MobileAdmin((_,[m])async=>{'items':[]})))));
    await t.pumpAndSettle();
    await t.tap(find.text('申请日历读取权限'));
    await t.pumpAndSettle();
    expect(generation,'');
    for(final target in ['gen1','']){
      await t.tap(find.byType(Switch));
      await t.pumpAndSettle();
      expect(generation,target);
    }
  });
  testWidgets('MCP settings validate address, pin owner and generation, confirm removal',(t)async{
    const channel=MethodChannel('minimax/bot-settings');
    final messenger=TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final calls=<Map>[];
    final rows=<Map>[];
    messenger.setMockMethodCallHandler(channel,(call)async{
      expect(call.method,'bunnyMcp');
      final Map m=call.arguments;
      calls.add(m);
      switch(m['op']){
        case 'add':rows.add({'id':m['id'],'url':m['url'],'transport':m['transport'],'generation':'v1','enabled':true});
        case 'disable':rows.single['enabled']=false;
        case 'remove':rows.clear();
      }
      return {'owner':'local','services':rows};
    });
    addTearDown(()=>messenger.setMockMethodCallHandler(channel,null));
    await t.pumpWidget(MaterialApp(home:Scaffold(body:MobileMcpPage(admin:MobileAdmin((_,[m])async=>{'items':[]})))));
    await t.pumpAndSettle();
    Future<void> tap(String text)async{await t.tap(find.text(text).last);await t.pumpAndSettle();}
    await tap('添加服务');
    await t.enterText(find.byType(TextFormField).first,'demo');
    await t.enterText(find.byType(TextFormField).last,'http://example.org');
    await tap('保存并启用');
    expect(calls.length,1);
    await t.enterText(find.byType(TextFormField).last,'https://example.org/mcp');
    await tap('保存并启用');
    expect(calls.last['owner'],'local');
    await tap('demo');
    expect(calls.last,{'op':'disable','owner':'local','generation':'v1','id':'demo'});
    await tap('删除');
    await tap('取消');
    expect(rows.length,1);
    await tap('删除');
    await tap('删除');
    expect(rows,isEmpty);
  });
  testWidgets('device permission does not automatically enable a connector',(t)async{
    const channel=MethodChannel('minimax/bot-settings');
    final messenger=TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final calls=<Map>[];
    var granted=false;
    messenger.setMockMethodCallHandler(channel,(call)async{
      final Map m=call.arguments;
      calls.add(m);
      if(m['op']=='locationPermission')granted=true;
      return {'owner':'local','services':[],
        'clock':{'granted':true,'generation':'c1'},
        'location':{'granted':granted,'generation':''}};
    });
    addTearDown(()=>messenger.setMockMethodCallHandler(channel,null));
    await t.pumpWidget(MaterialApp(home:Scaffold(body:MobileMcpPage(admin:MobileAdmin((_,[m])async=>{'items':[]})))));
    await t.pumpAndSettle();
    await t.tap(find.byType(Switch));
    await t.pumpAndSettle();
    expect(calls.last,{'op':'clockDisable','owner':'local','generation':'c1'});
    await t.tap(find.text('申请位置权限'));
    await t.pumpAndSettle();
    expect(calls.last['op'],'locationPermission');
    expect(t.widget<Switch>(find.byType(Switch).last).value,false);
    await t.tap(find.byType(Switch).last);
    await t.pumpAndSettle();
    expect(calls.last,{'op':'locationEnable','owner':'local','generation':''});
  });
  testWidgets('native approval precedes submission and stale UI revokes it',(t)async{
    const channel=MethodChannel('minimax/bot-settings');
    final messenger=TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final events=<String>[];
    var stale=false;
    messenger.setMockMethodCallHandler(channel,(call)async{
      events.add(call.arguments['op']);
      return {'ok':true};
    });
    addTearDown(()=>messenger.setMockMethodCallHandler(channel,null));
    Future<void> approve()=>approveDevice(id:'perm_12345678',action:'android_location_get',
      question:'location',version:'version',expires:5000,valid:()=>!stale || events.isEmpty,
      submit:()async{events.add('submit');});
    await approve();
    expect(events,['deviceApprove','submit']);
    events.clear();
    stale=true;
    await expectLater(approve(),throwsStateError);
    expect(events,['deviceApprove','deviceRevoke']);
  });
  test('task inbox preserves native binding without request parameters',(){
    final request = BunnyTaskRequest.fromMap({
      'requestId':'perm_12345678',
      'permission':{'action':'android_location_get','deviceVersion':'a'*64,'expiresAt':5000},
      'steps':[{'question':'获取位置？\n本机位置 · UTC'}],
    });
    expect(request.permissionTargetVersion,'a'*64);
    expect(request.permissionExpiresAtMs,5000);
    expect(request.steps.single.question,'获取位置？\n本机位置 · UTC');
  });
}
